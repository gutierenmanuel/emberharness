/** Comandos en vivo en la TUI real: el bloque de Bash enseña sus procesos, y /procesos se abre con el comando en marcha. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { FAKE_MODEL, fakeEnv, hasCli, makeSandbox } from './harness.js'
import { startTui } from './tui.js'

const sse = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: FAKE_MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

// Un `sleep` suelto lo bloquea la herramienta Bash; detrás de otro comando, no.
const BASH = { command: 'true; sleep 14', description: 'Prueba que duerme' }

/** Pide un comando Bash en el primer turno y contesta «listo» cuando le llega el resultado. */
function startServer() {
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const { pathname } = new URL(req.url)
      if (pathname.endsWith('/models')) return Response.json({ object: 'list', data: [{ id: FAKE_MODEL, object: 'model' }] })
      if (!pathname.endsWith('/chat/completions')) return new Response('nf', { status: 404 })
      const body = (await req.json()) as { stream?: boolean; messages: { role: string }[]; tools?: unknown[] }
      if (body.stream === false) {
        return Response.json({
          id: 'c',
          object: 'chat.completion',
          model: FAKE_MODEL,
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        })
      }
      const wantsTool = (body.tools?.length ?? 0) > 0 && !body.messages.some(m => m.role === 'tool')
      const call = { index: 0, id: 'call_0', type: 'function', function: { name: 'Bash', arguments: JSON.stringify(BASH) } }
      const out = wantsTool
        ? sse({ role: 'assistant', tool_calls: [call] }) + sse({}, 'tool_calls')
        : sse({ role: 'assistant', content: 'listo del todo' }) + sse({}, 'stop')
      return new Response(`${out}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
}

let server: ReturnType<typeof startServer>
beforeAll(() => {
  server = startServer()
})
afterAll(() => server.stop(true))

const pause = (ms: number) => new Promise(r => setTimeout(r, ms))

describe.skipIf(!hasCli)('comandos en vivo', () => {
  test('el bloque enseña sus procesos mientras corre, y /procesos se abre sin cortar el turno', async () => {
    const { configDir, cwd } = makeSandbox()
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(sleep:*)'] } }))
    // Con otro HOME no se ven las sesiones reales de la persona.
    const env = fakeEnv(`http://127.0.0.1:${server.port}/v1`, configDir, { HOME: configDir })
    const tui = startTui(env, cwd)
    try {
      await tui.waitFor(/for shortcuts|bypass|simple mode|❯|>/i, 30_000)
      await pause(2000)
      tui.line('duerme un rato')
      await tui.waitFor('sleep en pausa CPU 0%', 20_000)
      // El panel de todas las sesiones no se abre solo.
      expect(tui.text()).not.toContain('en marcha:')

      tui.line('/procesos')
      await tui.waitFor('1 comando en marcha: 1 espera', 10_000)
      await tui.waitFor('Prueba que duerme', 5000)
      expect(tui.text().replace(/\s+/g, '')).toContain('elige un comando · Esc sale'.replace(/\s+/g, ''))

      tui.type('\x1b')
      await tui.waitFor('listo del todo', 30_000)
    } finally {
      await tui.stop()
    }
  }, 90_000)
})

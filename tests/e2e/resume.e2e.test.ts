/**
 * Contract the Matrix bridge relies on: `--resume <uuid>` continues a
 * conversation from the transcript left by a previous run.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { CLI, FAKE_MODEL, fakeEnv, findTranscript, hasCli, makeSandbox, startFakeOpenAI } from './harness.js'
import { startTui } from './tui.js'

const SESSION_ID = '99999999-aaaa-4bbb-8ccc-dddddddddddd'
let fake: ReturnType<typeof startFakeOpenAI>

beforeAll(() => {
  fake = startFakeOpenAI('respuesta para reanudar')
})
afterAll(() => fake.stop())

async function run(args: string[], configDir: string, cwd: string) {
  const proc = Bun.spawn([CLI, '-p', ...args, '--output-format', 'stream-json', '--verbose'], {
    cwd,
    env: fakeEnv(fake.baseUrl, configDir),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 90_000,
  })
  const out = await new Response(proc.stdout).text()
  await proc.exited
  return out.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l))
}

describe.skipIf(!hasCli)('resume e2e', () => {
  test('--resume <uuid> continues the conversation with the earlier history', async () => {
    const { configDir, cwd } = makeSandbox()

    const first = await run(['PRIMERA_PREGUNTA_ABC', '--session-id', SESSION_ID], configDir, cwd)
    expect(first.find(e => e.type === 'result')?.subtype).toBe('success')
    const transcript = findTranscript(configDir, SESSION_ID)
    expect(transcript).not.toBeNull()
    const sizeBefore = readFileSync(transcript!, 'utf8').length

    const before = fake.requests.length
    const second = await run(['SEGUNDA_PREGUNTA_XYZ', '--resume', SESSION_ID], configDir, cwd)
    const result = second.find(e => e.type === 'result')
    expect(result?.subtype).toBe('success')
    expect(result?.session_id).toBe(SESSION_ID)

    // The model saw both turns.
    const sent = JSON.stringify(fake.requests.slice(before))
    expect(sent).toContain('PRIMERA_PREGUNTA_ABC')
    expect(sent).toContain('SEGUNDA_PREGUNTA_XYZ')

    // The same transcript grew.
    const after = readFileSync(transcript!, 'utf8')
    expect(after.length).toBeGreaterThan(sizeBefore)
    expect(after).toContain('SEGUNDA_PREGUNTA_XYZ')
  }, 150_000)

  test('/resume <alias> reanuda la sesión que lo llevaba y explica cuando no puede', async () => {
    const { configDir, cwd } = makeSandbox()
    await run(['PRIMERA_PREGUNTA_ABC', '--session-id', SESSION_ID], configDir, cwd)
    const transcript = findTranscript(configDir, SESSION_ID)!
    const alias = { animal: 'elefante', adjective: 'verde', emoji: '🐘', alias: 'elefante verde', cwd: '/otro/sitio' }
    writeFileSync(join(configDir, 'session-aliases.json'), JSON.stringify({ [SESSION_ID]: alias }))

    const open = () => startTui({ ...fakeEnv(fake.baseUrl, configDir), XDG_RUNTIME_DIR: configDir }, cwd)

    let tui = open()
    try {
      await tui.waitFor('❯')
      tui.line('/resume gato negro')
      await tui.waitFor('No hay ninguna sesión con el alias «gato negro»')
      tui.line('/resume elefante verde')
      await tui.waitFor('PRIMERA_PREGUNTA_ABC')
    } finally {
      await tui.stop()
    }

    // El mismo transcript en otro proyecto: no se puede reanudar aquí, dice desde dónde.
    await run(['OTRA_SESION', '--session-id', '11111111-2222-4333-8444-555555555555'], configDir, cwd)
    const other = join(dirname(dirname(transcript)), '-otro-sitio')
    mkdirSync(other, { recursive: true })
    renameSync(transcript, join(other, basename(transcript)))
    tui = open()
    try {
      await tui.waitFor('❯')
      tui.line('/resume elefante verde')
      await tui.waitFor('es de otro directorio')
    } finally {
      await tui.stop()
    }
  }, 150_000)

  test('el modelo cambia de conversación con SessionConfig resume cuando se lo piden', async () => {
    const { configDir, cwd } = makeSandbox()
    await run(['PRIMERA_PREGUNTA_ABC', '--session-id', SESSION_ID], configDir, cwd)
    const alias = { animal: 'elefante', adjective: 'verde', emoji: '🐘', alias: 'elefante verde', cwd }
    writeFileSync(join(configDir, 'session-aliases.json'), JSON.stringify({ [SESSION_ID]: alias }))

    // Modelo falso: ante VUELVE llama a la tool; con el resultado delante, contesta.
    const bodies: string[] = []
    const chunk = (delta: object, finish: string | null = null) =>
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: FAKE_MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        if (!new URL(req.url).pathname.endsWith('/chat/completions')) return Response.json({ object: 'list', data: [{ id: FAKE_MODEL, object: 'model' }] })
        const body = (await req.json()) as { messages: { role: string }[] }
        const text = JSON.stringify(body.messages)
        bodies.push(text)
        const call = text.includes('VUELVE') && !body.messages.some(m => m.role === 'tool')
        const args = JSON.stringify({ op: 'resume', value: 'elefante verde' })
        const out = call
          ? chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'SessionConfig', arguments: args } }] }) + chunk({}, 'tool_calls')
          : chunk({ role: 'assistant', content: 'RESPUESTA_FINAL' }) + chunk({}, 'stop')
        return new Response(out + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
      },
    })
    const env = fakeEnv(`http://127.0.0.1:${server.port}/v1`, configDir, { XDG_RUNTIME_DIR: configDir, FNHARNESS_SESSION_CONFIG: '1', FNHARNESS_LOCAL_LEAN: '0', FNHARNESS_CONTEXT_PROFILE: 'full' })
    const tui = startTui(env, cwd)
    try {
      await tui.waitFor('❯')
      tui.line('VUELVE a elefante verde')
      await tui.waitFor('PRIMERA_PREGUNTA_ABC')
      expect(bodies.some(b => b.includes('al terminar este turno'))).toBe(true)
      // Lo siguiente que se escribe va a la conversación reanudada, con su historial y sin el de la anterior.
      tui.line('TERCERA_PREGUNTA')
      const end = Date.now() + 20_000
      while (!bodies.some(b => b.includes('TERCERA_PREGUNTA')) && Date.now() < end) await Bun.sleep(100)
      const last = bodies.find(b => b.includes('TERCERA_PREGUNTA')) ?? ''
      expect(last).toContain('PRIMERA_PREGUNTA_ABC')
      expect(last).not.toContain('VUELVE')
    } finally {
      await tui.stop()
      server.stop(true)
    }
  }, 150_000)
})

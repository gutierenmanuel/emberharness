/**
 * Recap («※ recap: …») al terminar una conversación, end to end. Un backend
 * OpenAI falso hace dos llamadas a Glob y responde; con el silencio configurado
 * a 2 s el ./cli real debe pintar el recap y guardarlo en el transcript como
 * `{"type":"system","subtype":"away_summary",...}`. Un turno trivial no genera
 * recap y FNHARNESS_RECAP=0 lo apaga.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { FAKE_MODEL, fakeEnv, hasCli, makeSandbox } from './harness.js'
import { startTui } from './tui.js'

const RECAP_TEXT = 'Pruebas el recap de EmberHarness. Siguiente: revisar el transcript.'

let server: ReturnType<typeof Bun.serve>
let baseUrl = ''
let recapRequests = 0

type Msg = { role: string; content?: unknown }

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(p => (p as { text?: string }).text ?? '').join('')
  return ''
}

const chunk = (o: object) =>
  `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: FAKE_MODEL, ...o })}\n\n`
const sse = (...parts: string[]) =>
  new Response(parts.join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
const sayStream = (t: string) =>
  sse(
    chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: t }, finish_reason: null }] }),
    chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    chunk({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } }),
  )
const toolStream = (n: number) =>
  sse(
    chunk({
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name: 'Glob', arguments: '{"pattern":"*.nada"}' } }],
          },
          finish_reason: null,
        },
      ],
    }),
    chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
    chunk({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } }),
  )

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname.endsWith('/models')) {
        return Response.json({ object: 'list', data: [{ id: FAKE_MODEL, object: 'model' }] })
      }
      if (!url.pathname.endsWith('/chat/completions')) return new Response('nf', { status: 404 })
      const body = (await req.json()) as { stream?: boolean; messages: Msg[] }
      const last = body.messages[body.messages.length - 1]
      const isRecap = textOf(last?.content).includes('stepped away')
      if (isRecap) recapRequests++
      if (isRecap && body.stream === false) {
        return Response.json({
          id: 'x',
          object: 'chat.completion',
          model: FAKE_MODEL,
          choices: [{ index: 0, message: { role: 'assistant', content: RECAP_TEXT }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
        })
      }
      if (isRecap) return sayStream(RECAP_TEXT)
      const firstUser = textOf(body.messages.find(m => m.role === 'user')?.content)
      const toolResults = body.messages.filter(m => m.role === 'tool').length
      if (firstUser.includes('trabaja') && toolResults < 2) return toolStream(toolResults)
      return sayStream('Hecho.')
    },
  })
  baseUrl = `http://127.0.0.1:${server.port}/v1`
})
afterAll(() => server.stop(true))

function readEntries(configDir: string): Array<Record<string, unknown>> {
  const projects = join(configDir, 'projects')
  if (!existsSync(projects)) return []
  const out: Array<Record<string, unknown>> = []
  for (const d of readdirSync(projects)) {
    for (const f of readdirSync(join(projects, d))) {
      if (!f.endsWith('.jsonl')) continue
      for (const l of readFileSync(join(projects, d, f), 'utf8').split('\n')) {
        if (l.trim()) out.push(JSON.parse(l))
      }
    }
  }
  return out
}

async function openTui(extra: Record<string, string> = {}) {
  const { configDir, cwd } = makeSandbox()
  const tui = startTui(fakeEnv(baseUrl, configDir, { FNHARNESS_RECAP_IDLE_SECONDS: '2', ...extra }), cwd)
  await tui.waitFor(/for shortcuts|bypass|simple mode|❯|>/i, 30_000)
  await new Promise(r => setTimeout(r, 2000))
  return { tui, configDir }
}

describe.skipIf(!hasCli)('recap al terminar la conversación e2e', () => {
  test('turno con trabajo real: pinta el recap y lo guarda en el transcript', async () => {
    const { tui, configDir } = await openTui()
    try {
      tui.line('trabaja por favor')
      await tui.waitFor('Hecho.', 30_000)
      await tui.waitFor('recap:', 30_000)
      await tui.waitFor('Siguiente: revisar el transcript.', 5_000)
      await new Promise(r => setTimeout(r, 1000))
      const recaps = readEntries(configDir).filter(e => e.type === 'system' && e.subtype === 'away_summary')
      expect(recaps).toHaveLength(1)
      expect(recaps[0]).toMatchObject({ type: 'system', subtype: 'away_summary', content: RECAP_TEXT })
      expect(typeof recaps[0]!.timestamp).toBe('string')
      expect(typeof recaps[0]!.sessionId).toBe('string')
    } finally {
      await tui.stop()
    }
  }, 90_000)

  test('turno trivial: sin recap', async () => {
    const before = recapRequests
    const { tui, configDir } = await openTui()
    try {
      tui.line('hola')
      await tui.waitFor('Hecho.', 30_000)
      await new Promise(r => setTimeout(r, 5000))
      expect(tui.text()).not.toContain('recap:')
      expect(recapRequests).toBe(before)
      expect(readEntries(configDir).some(e => e.subtype === 'away_summary')).toBe(false)
    } finally {
      await tui.stop()
    }
  }, 60_000)

  test('FNHARNESS_RECAP=0 lo apaga', async () => {
    const before = recapRequests
    const { tui, configDir } = await openTui({ FNHARNESS_RECAP: '0' })
    try {
      tui.line('trabaja por favor')
      await tui.waitFor('Hecho.', 30_000)
      await new Promise(r => setTimeout(r, 5000))
      expect(tui.text()).not.toContain('recap:')
      expect(recapRequests).toBe(before)
      expect(readEntries(configDir).some(e => e.subtype === 'away_summary')).toBe(false)
    } finally {
      await tui.stop()
    }
  }, 60_000)
})

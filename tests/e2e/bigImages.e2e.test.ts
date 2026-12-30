/**
 * Images bigger than the API accepts, against a fake Anthropic API that refuses
 * them like the real one: with more than 20 images in the request, any with a
 * side over the limit fails it, and so does every later request of the session.
 * It drives the real ./cli because the compiled binary is where resizing broke:
 * from source it always worked.
 */

import { describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { readImageDimensions } from '../../src/utils/imageResizer.js'
import { makeImage } from '../../src/utils/testImages.js'
import { CLI, findTranscript, hasCli, makeSandbox } from './harness.js'

const SESSION_ID = '99999999-aaaa-4bbb-8ccc-eeeeeeeeeeee'
const IMAGES = 22
const MAX_SIDE = 2000

type Block = { type: string; content?: unknown; source?: { data: string } }
type Body = { model?: string; messages?: { content: string | Block[] }[] }
type Reply = { text: string } | { read: string[] }

function sse(model: string, reply: Reply): string {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  const usage = { input_tokens: 10, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const blocks =
    'read' in reply
      ? reply.read.map((file_path, i) => [
          { type: 'tool_use', id: `toolu_${i}`, name: 'Read', input: {} },
          { type: 'input_json_delta', partial_json: JSON.stringify({ file_path }) },
        ])
      : [[{ type: 'text', text: '' }, { type: 'text_delta', text: reply.text }]]
  return [
    ev('message_start', { message: { id: `msg_${Math.random()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } }),
    ...blocks.map(([content_block, delta], index) =>
      ev('content_block_start', { index, content_block }) + ev('content_block_delta', { index, delta }) + ev('content_block_stop', { index }),
    ),
    ev('message_delta', { delta: { stop_reason: 'read' in reply ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } }),
    ev('message_stop', {}),
  ].join('')
}

function imagesIn(body: Body): string[] {
  const inside = (b: Block): string[] =>
    b.type === 'image' ? [b.source!.data] : Array.isArray(b.content) ? (b.content as Block[]).flatMap(inside) : []
  return (body.messages ?? []).flatMap(m => (Array.isArray(m.content) ? m.content.flatMap(inside) : []))
}
const longestSide = (data: string) => {
  const size = readImageDimensions(Buffer.from(data, 'base64'))!
  return Math.max(size.width, size.height)
}

/** Fake API: rejects like the real one; `plan` answers the accepted requests. */
function startApi(plan: (body: Body, images: string[]) => Reply) {
  const accepted: string[][] = []
  let rejected = 0
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      if (!new URL(req.url).pathname.endsWith('/v1/messages')) return new Response(null, { status: 404 })
      const body = (await req.json()) as Body
      const images = imagesIn(body)
      if (images.length > 20 && images.some(d => longestSide(d) > MAX_SIDE)) {
        rejected++
        const message = `messages.1.content.0.image.source.base64.data: At least one of the image dimensions exceed max allowed size for many-image requests: ${MAX_SIDE} pixels`
        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message } }, { status: 400 })
      }
      accepted.push(images)
      return new Response(sse(body.model ?? '', plan(body, images)), { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, accepted, rejected: () => rejected, stop: () => server.stop(true) }
}

function sandbox(url: string) {
  const { configDir, cwd } = makeSandbox()
  const json = (name: string, data: object) => writeFileSync(join(configDir, name), JSON.stringify(data), { mode: 0o600 })
  json('.credentials.json', { claudeAiOauth: { accessToken: 'fake', refreshToken: 'fake', expiresAt: Date.now() + 30 * 24 * 3600 * 1000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max', rateLimitTier: null } })
  json('accounts.json', { active: 'claude', accounts: { claude: { kind: 'anthropic', label: 'Claude (Anthropic)', baseUrl: url } } })
  const env: Record<string, string | undefined> = { ...process.env }
  for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC_|FNHARNESS_|OTEL_|DISABLE_)/.test(k)) delete env[k]
  Object.assign(env, { CLAUDE_CONFIG_DIR: configDir, FNHARNESS_DISABLE_MODELS_FETCH: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' })
  return { configDir, cwd, env }
}

async function run(box: ReturnType<typeof sandbox>, args: string[]): Promise<string> {
  const proc = Bun.spawn([CLI, '-p', ...args, '--model', 'claude-opus-5-6', '--dangerously-skip-permissions'], { cwd: box.cwd, env: box.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 80_000 })
  const out = await new Response(proc.stdout).text()
  await proc.exited
  return out
}

describe.skipIf(!hasCli)('images over the API limits e2e', () => {
  test('una sesión que lee más de 20 capturas gigantes sigue viva', async () => {
    const api = startApi((_, images) => (images.length ? { text: 'FIN_E2E' } : { read: files }))
    const box = sandbox(api.url)
    const big = await makeImage('jpeg', 3360, 1302)
    const files = Array.from({ length: IMAGES }, (_, i) => join(box.cwd, `captura_${i}.jpg`))
    for (const f of files) writeFileSync(f, big)
    try {
      expect(await run(box, ['LEE_CAPTURAS'])).toContain('FIN_E2E')
      expect(api.rejected()).toBe(0)
      expect(api.accepted.at(-1)).toHaveLength(IMAGES)
    } finally {
      api.stop()
    }
  }, 90_000)

  test('--resume revive una sesión que ya había muerto por una imagen gigante', async () => {
    const api = startApi((body, images) =>
      images.length === 0 ? { read: files } : { text: JSON.stringify(body.messages).includes('SIGUE') ? 'REVIVIDA_E2E' : 'FIN_E2E' },
    )
    const box = sandbox(api.url)
    const files = Array.from({ length: IMAGES }, (_, i) => join(box.cwd, `captura_${i}.jpg`))
    const small = await makeImage('jpeg', 640, 248)
    for (const f of files) writeFileSync(f, small)
    try {
      expect(await run(box, ['LEE_CAPTURAS', '--session-id', SESSION_ID])).toContain('FIN_E2E')
      // The transcript an older build would have left: the same reads at full size.
      const transcript = findTranscript(box.configDir, SESSION_ID)!
      const big = (await makeImage('jpeg', 3360, 1302)).toString('base64')
      writeFileSync(transcript, readFileSync(transcript, 'utf8').replaceAll(small.toString('base64'), big))

      expect(await run(box, ['SIGUE', '--resume', SESSION_ID])).toContain('REVIVIDA_E2E')
      expect(api.rejected()).toBe(0)
      // All of them: the parallel reads of a session this big used to be lost on resume.
      expect(api.accepted.at(-1)).toHaveLength(IMAGES)
    } finally {
      api.stop()
    }
  }, 180_000)
})

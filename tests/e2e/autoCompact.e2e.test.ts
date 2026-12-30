/**
 * Auto-compaction of a Claude model with a 1M window: it fires at 600k tokens
 * of context, not before, and `--autocompact` moves it for one session. The
 * real ./cli runs a two-step turn against a fake Anthropic API that reports
 * whatever context size each case needs.
 */

import { describe, expect, test } from 'bun:test'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { CLI, hasCli, makeSandbox } from './harness.js'

type Body = { model?: string; messages?: Array<{ content?: unknown }> }
type Reply = { text: string } | { bash: string }

const SUMMARY_PROMPT = 'Your task is to create a detailed summary'

function sse(model: string, reply: Reply, contextTokens: number): string {
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
  const output = 3
  const usage = { input_tokens: 10, output_tokens: output, cache_creation_input_tokens: 0, cache_read_input_tokens: contextTokens - 10 - output }
  const [block, delta] =
    'bash' in reply
      ? [
          { type: 'tool_use', id: 'toolu_fake_1', name: 'Bash', input: {} },
          { type: 'input_json_delta', partial_json: JSON.stringify({ command: reply.bash }) },
        ]
      : [
          { type: 'text', text: '' },
          { type: 'text_delta', text: reply.text },
        ]
  return (
    ev('message_start', { message: { id: `msg_${Math.random()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } }) +
    ev('content_block_start', { index: 0, content_block: block }) +
    ev('content_block_delta', { index: 0, delta }) +
    ev('content_block_stop', { index: 0 }) +
    ev('message_delta', { delta: { stop_reason: 'bash' in reply ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: output } }) +
    ev('message_stop', {})
  )
}

/**
 * One `-p` turn: the model runs a command with `contextTokens` in context and
 * answers in the next request, which is where auto-compact may step in.
 */
async function runTurn(contextTokens: number, args: string[] = []) {
  const requests: string[] = []
  const api = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      if (!new URL(req.url).pathname.endsWith('/v1/messages')) return new Response(null, { status: 404 })
      const body = (await req.json()) as Body
      const text = JSON.stringify(body.messages)
      requests.push(text)
      const reply: Reply = text.includes(SUMMARY_PROMPT)
        ? { text: '<summary>RESUMEN_E2E</summary>' }
        : text.includes('tool_result') || text.includes('RESUMEN_E2E')
          ? { text: 'FIN_E2E' }
          : { bash: 'echo paso' }
      return new Response(sse(body.model ?? '', reply, 'bash' in reply ? contextTokens : 1_000), { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  try {
    const { configDir, cwd } = makeSandbox()
    writeFileSync(
      join(configDir, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'fake', refreshToken: 'fake', expiresAt: Date.now() + 30 * 24 * 3600 * 1000, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max', rateLimitTier: null } }),
      { mode: 0o600 },
    )
    writeFileSync(
      join(configDir, 'accounts.json'),
      JSON.stringify({ active: 'claude', accounts: { claude: { kind: 'anthropic', label: 'Claude (Anthropic)', baseUrl: `http://127.0.0.1:${api.port}` } } }),
      { mode: 0o600 },
    )
    const env: Record<string, string | undefined> = { ...process.env }
    for (const k of Object.keys(env)) if (/^(CLAUDE|ANTHROPIC_|FNHARNESS_|OTEL_|DISABLE_)/.test(k)) delete env[k]
    Object.assign(env, { CLAUDE_CONFIG_DIR: configDir, FNHARNESS_DISABLE_MODELS_FETCH: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' })
    const proc = Bun.spawn([CLI, '-p', 'ENCARGO_E2E', '--model', 'claude-opus-5-6', '--dangerously-skip-permissions', ...args], { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 60_000 })
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    await proc.exited
    if (!out.includes('FIN_E2E')) console.error('stdout:', out.slice(0, 1500), '\nstderr:', err.slice(0, 1500))
    return { out, summaries: requests.filter(r => r.includes(SUMMARY_PROMPT)).length, last: requests.at(-1) ?? '' }
  } finally {
    api.stop(true)
  }
}

describe.skipIf(!hasCli)('auto-compact on a Claude model e2e', () => {
  test('compacts once at 600k and goes on from the summary', async () => {
    const r = await runTurn(600_000)
    expect(r.out).toContain('FIN_E2E')
    expect(r.summaries).toBe(1)
    expect(r.last).toContain('RESUMEN_E2E')
    expect(r.last).not.toContain('toolu_fake_1')
  }, 90_000)

  test('does not compact just below 600k', async () => {
    const r = await runTurn(598_000)
    expect(r.out).toContain('FIN_E2E')
    expect(r.summaries).toBe(0)
    expect(r.last).toContain('toolu_fake_1')
  }, 90_000)

  test('--autocompact 800k raises it for the session', async () => {
    const r = await runTurn(700_000, ['--autocompact', '800k'])
    expect(r.out).toContain('FIN_E2E')
    expect(r.summaries).toBe(0)
  }, 90_000)
})

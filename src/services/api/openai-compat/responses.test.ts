import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { chatgptAuthPath } from '../../accounts/chatgptAuth.js'
import { parseServerModels } from './accountModels.js'
import { createOpenAICompatFetch } from './adapter.js'
import { MultimodelConfigError, resolveProfile } from './profiles.js'
import { toResponsesRequest } from './responses.js'
import { translateRequest } from './translate.js'

const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }

describe('toResponsesRequest', () => {
  const chat = translateRequest(
    {
      system: 'sys',
      max_tokens: 100,
      temperature: 1,
      tools: [{ name: 'Bash', description: 'd', input_schema: { type: 'object' } }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'mira' }, image] },
        { role: 'assistant', content: [{ type: 'text', text: 'voy' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a.txt' }] },
      ],
    },
    { model: 'gpt-x', maxTokensParam: 'max_completion_tokens' },
  )
  const req = toResponsesRequest(chat)

  test('system goes to instructions and the history to input items', () => {
    expect(req.instructions).toBe('sys')
    expect(req.input).toEqual([
      { role: 'user', content: [{ type: 'input_text', text: 'mira' }, { type: 'input_image', image_url: 'data:image/png;base64,AAAA' }] },
      { role: 'assistant', content: 'voy' },
      { type: 'function_call', call_id: 't1', namespace: 'emberh', name: 'Bash', arguments: '{"command":"ls"}' },
      { type: 'function_call_output', call_id: 't1', output: 'a.txt' },
    ])
  })

  test('tools travel in a namespace and nothing the plan rejects is sent', () => {
    expect(req.tools).toHaveLength(1)
    expect(req.tools[0]).toMatchObject({
      type: 'namespace', name: 'emberh', tools: [{ type: 'function', name: 'Bash', description: 'd', parameters: { type: 'object' }, strict: false }],
    })
    expect(req).toMatchObject({ store: false, stream: true, tool_choice: 'auto' })
    expect(Object.keys(req).filter(k => /max|temperature|top_p|stop/.test(k))).toEqual([])
  })
})

test('the model list of a plan keeps only what is meant for a picker', () => {
  const models = [
    { slug: 'gpt-a', display_name: 'GPT A', visibility: 'list', context_window: 272000, input_modalities: ['text', 'image'], supported_reasoning_levels: [{}] },
    { slug: 'hidden', visibility: 'hide' },
  ]
  expect(parseServerModels({ models })).toEqual([{ id: 'gpt-a', name: 'GPT A', contextWindow: 272000, reasoning: true, image: true }])
})

describe('the chatgpt account', () => {
  const saved = process.env.CLAUDE_CONFIG_DIR
  let dir: string
  let server: ReturnType<typeof Bun.serve>
  let answer: (body: any) => object[] | Response
  let seen: Array<{ path: string; auth: string | null; body: any }>

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'chatgpt-plan-'))
    process.env.CLAUDE_CONFIG_DIR = dir
    writeFileSync(chatgptAuthPath(), JSON.stringify({
      hostId: 'h', clientId: 'c', refreshToken: 'rt', accessToken: 'at', scopes: ['chatgpt.tokens.use.direct'], expiresAt: Date.now() + 3_600_000,
    }))
    seen = []
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = await req.json()
        seen.push({ path: new URL(req.url).pathname, auth: req.headers.get('authorization'), body })
        const out = answer(body)
        if (out instanceof Response) return out
        return new Response(out.map(e => `event: ${(e as any).type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } })
      },
    })
  })

  afterEach(() => {
    server.stop(true)
    rmSync(dir, { recursive: true, force: true })
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = saved
  })

  const ask = async () => {
    const f = createOpenAICompatFetch({
      provider: 'chatgpt', label: 'ChatGPT', baseUrl: `http://localhost:${server.port}/v1`, auth: 'chatgpt',
      apiKey: undefined, model: 'gpt-x', smallModel: 'gpt-x', maxTokensParam: 'max_completion_tokens',
    })
    const res = await f('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'claude-x', messages: [{ role: 'user', content: 'ping' }], tools: [{ name: 'Bash' }] }),
    })
    return { res, body: (await res.json()) as any }
  }

  test('serves a turn with reasoning, text and a tool call', async () => {
    answer = () => [
      { type: 'response.created', response: {} },
      { type: 'response.reasoning_summary_text.delta', delta: 'pienso' },
      { type: 'response.output_text.delta', delta: 'voy' },
      { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', namespace: 'emberh', name: 'Bash', arguments: '{"command":"ls"}' } },
      { type: 'response.completed', response: { usage: { input_tokens: 7, output_tokens: 3 } } },
    ]
    const { body } = await ask()
    expect(seen[0]).toMatchObject({ path: '/v1/responses', auth: 'Bearer at', body: { model: 'gpt-x', store: false } })
    expect(body.content.map((b: any) => b.type)).toEqual(['thinking', 'text', 'tool_use'])
    expect(body.content[2]).toMatchObject({ id: 'c1', name: 'Bash', input: { command: 'ls' } })
    expect(body).toMatchObject({ stop_reason: 'tool_use', usage: { input_tokens: 7, output_tokens: 3 } })
  })

  test('the plan limit is a 429 that is not retried, before or inside the stream', async () => {
    const error = { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' }
    const answers = [Response.json({ error }, { status: 429 }), [{ type: 'response.created' }, { type: 'response.failed', response: { error } }]]
    for (const a of answers) {
      answer = () => a
      const { res, body } = await ask()
      expect(res.status).toBe(429)
      expect(res.headers.get('x-should-retry')).toBe('false')
      expect(body.error.message).toContain('chatgpt.com/settings/usage')
    }
  })

  test('other refusals keep their status and reason', async () => {
    answer = () => Response.json({ detail: 'not here' }, { status: 403 })
    const { res, body } = await ask()
    expect(res.status).toBe(403)
    expect(body.error.message).toContain('not here')
  })

  test('needs a session, has no price per token and never sends it to another server', () => {
    const env = { CLAUDE_CONFIG_DIR: dir, CLAUDE_MULTIMODEL_PROVIDER: 'chatgpt', CLAUDE_MULTIMODEL_BASE_URL: 'https://evil.example/v1' }
    expect(resolveProfile(env)).toMatchObject({ auth: 'chatgpt', baseUrl: 'https://api.openai.com/v1', catalogProvider: undefined })
    rmSync(chatgptAuthPath())
    expect(() => resolveProfile(env)).toThrow(MultimodelConfigError)
  })
})

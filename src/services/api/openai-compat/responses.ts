/**
 * Responses API wire format, the only one the ChatGPT plan accepts.
 *
 * The request is derived from the Chat Completions body `translateRequest`
 * already builds, and the events are turned back into Chat Completions chunks,
 * so everything before and after is the code every other account uses. Pure.
 */

import { createHash } from 'crypto'
import type { Chunk } from './stream.js'

type Json = Record<string, any>

/** On this route functions are only accepted inside a namespace. */
const NAMESPACE = 'emberh'

const PLAN_LIMIT = 'subscription_sharing_usage_limit_exceeded'

/** A request the backend refused, before or inside the stream. */
export class ResponsesError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** False when repeating the same request cannot help. */
    readonly retry = true,
  ) {
    super(message)
  }
}

function inputPart(part: Json): Json {
  return part.type === 'image_url'
    ? { type: 'input_image', image_url: part.image_url.url }
    : { type: 'input_text', text: part.text }
}

function inputItems(m: Json): Json[] {
  if (m.role === 'tool') return [{ type: 'function_call_output', call_id: m.tool_call_id, output: m.content }]
  if (m.role === 'user') {
    return [{ role: 'user', content: typeof m.content === 'string' ? m.content : m.content.map(inputPart) }]
  }
  return [
    ...(m.content ? [{ role: 'assistant', content: m.content }] : []),
    ...(m.tool_calls ?? []).map((c: Json) => ({
      type: 'function_call',
      call_id: c.id,
      namespace: NAMESPACE,
      name: c.function.name,
      arguments: c.function.arguments,
    })),
  ]
}

/**
 * Chat Completions body -> Responses body. Sampling and output caps are left
 * out on purpose: this route rejects them.
 */
export function toResponsesRequest(chat: Json): Json {
  const messages = chat.messages as Json[]
  const instructions = messages
    .filter(m => m.role === 'system')
    .map(m => m.content)
    .join('\n\n')
  return {
    model: chat.model,
    instructions,
    input: messages.filter(m => m.role !== 'system').flatMap(inputItems),
    ...(chat.tools
      ? {
          tools: [
            {
              type: 'namespace',
              name: NAMESPACE,
              description: 'Tools of the coding harness, run on the machine of the user.',
              tools: chat.tools.map((t: Json) => ({ type: 'function', ...t.function, strict: false })),
            },
          ],
          tool_choice: typeof chat.tool_choice === 'object' ? 'required' : (chat.tool_choice ?? 'auto'),
        }
      : {}),
    reasoning: { summary: 'auto' },
    // Same system prompt, same cache: keeps the turns of a session together.
    prompt_cache_key: createHash('sha256').update(instructions).digest('hex').slice(0, 32),
    store: false,
    stream: true,
  }
}

/** Error of the API -> what to tell the person and how the harness should react. */
export function toResponsesError(error: Json, httpStatus?: number): ResponsesError {
  const code = String(error?.code ?? '')
  const detail = [code, error?.message].filter(Boolean).join(': ') || 'sin detalle'
  if (code === PLAN_LIMIT) {
    return new ResponsesError(
      429,
      'Has llegado al límite de uso de tu plan de ChatGPT o al tope que tenga esta app: https://chatgpt.com/settings/usage',
      false,
    )
  }
  const status = httpStatus ?? (/^(invalid|context_length)/.test(code) ? 400 : 500)
  return new ResponsesError(status, `ChatGPT error (${status}): ${detail}`)
}

/** Error body of a non-2xx answer: `{error: {...}}`, or `{detail}` when it was refused at the door. */
export function parseErrorBody(text: string): Json {
  try {
    const body = JSON.parse(text)
    return typeof body.error === 'object' && body.error ? body.error : { message: body.detail ?? text }
  } catch {
    return { message: text.slice(0, 2000) }
  }
}

async function* toChatChunks(events: AsyncIterable<Json>): AsyncGenerator<Chunk> {
  const delta = (d: Json): Chunk => ({ choices: [{ delta: d }] })
  let calls = 0
  for await (const e of events) {
    switch (e.type) {
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        yield delta({ content: e.delta })
        break
      case 'response.reasoning_summary_text.delta':
        yield delta({ reasoning_content: e.delta })
        break
      case 'response.reasoning_summary_text.done':
        yield delta({ reasoning_content: '\n\n' })
        break
      case 'response.output_item.done':
        if (e.item?.type === 'function_call') {
          const { call_id: id, name, arguments: args } = e.item
          yield delta({ tool_calls: [{ index: calls++, id, function: { name, arguments: args } }] })
        }
        break
      case 'response.completed':
      case 'response.incomplete': {
        const usage = e.response?.usage
        yield {
          choices: [{ delta: {}, finish_reason: e.type === 'response.completed' ? 'stop' : 'length' }],
          usage: usage ? { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens } : null,
        }
        return
      }
      case 'response.failed':
      case 'error':
        throw toResponsesError(e.response?.error ?? e.error ?? e)
    }
  }
  throw new ResponsesError(502, 'ChatGPT cortó la respuesta antes de terminar')
}

/**
 * Responses events -> Chat Completions chunks. Waits for the first real one, so
 * a request refused once the stream is open (plan limit) is still an HTTP error.
 */
export async function openChatChunks(events: AsyncIterable<Json>): Promise<AsyncGenerator<Chunk>> {
  const chunks = toChatChunks(events)
  const first = await chunks.next()
  return (async function* () {
    for (let r = first; !r.done; r = await chunks.next()) yield r.value
  })()
}

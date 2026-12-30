/**
 * OpenAI-compatible fetch adapter
 *
 * Plugged into the Anthropic SDK as its `fetch`, it intercepts Messages API
 * calls and serves them from any OpenAI Chat Completions backend, so the whole
 * harness (tools, agents, MCP, hooks) runs unchanged on non-Anthropic models.
 */

import { chatgptAccessToken } from '../../accounts/chatgptAuth.js'
import type { MultimodelProfile } from './profiles.js'
import { ResponsesError, openChatChunks, parseErrorBody, toResponsesError, toResponsesRequest } from './responses.js'
import {
  collectMessage,
  encodeSSE,
  parseSSE,
  toAnthropicEvents,
} from './stream.js'
import {
  buildSpeedSample,
  isLocalBaseUrl,
  localSpeedEnabled,
  recordSpeedSample,
} from './speedStats.js'
import { resolveModel, translateRequest, type AnthropicRequest } from './translate.js'

function errorResponse(status: number, message: string, retry = true): Response {
  return new Response(
    JSON.stringify({ type: 'error', error: { type: 'api_error', message } }),
    { status, headers: { 'Content-Type': 'application/json', ...(retry ? {} : { 'x-should-retry': 'false' }) } },
  )
}

function planErrorResponse(err: unknown): Response {
  if (err instanceof ResponsesError) return errorResponse(err.status, err.message, err.retry)
  return errorResponse(502, err instanceof Error ? err.message : String(err))
}

async function readBody(init?: RequestInit): Promise<AnthropicRequest> {
  try {
    const text =
      init?.body instanceof ReadableStream
        ? await new Response(init.body).text()
        : typeof init?.body === 'string'
          ? init.body
          : '{}'
    return JSON.parse(text)
  } catch {
    return {}
  }
}

/**
 * Endpoint + model pairs that refuse function tools while reasoning is on
 * (gpt-6-luna on Chat Completions). Learned from the backend's own 400, so the
 * later requests of this process go out right the first time.
 */
const toolsNeedNoReasoning = new Set<string>()

/** Pure: is this error the "function tools conflict with 'reasoning_effort'" one? */
function refusesToolsWithReasoning(status: number, detail: string): boolean {
  if (status !== 400) return false
  try {
    const error = JSON.parse(detail).error
    return error?.param === 'reasoning_effort' && /tools/i.test(error.message ?? '')
  } catch {
    return false
  }
}

export function createOpenAICompatFetch(
  profile: MultimodelProfile,
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const viaPlan = profile.auth === 'chatgpt'
  const endpoint = `${profile.baseUrl}/${viaPlan ? 'responses' : 'chat/completions'}`

  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.includes('/v1/messages')) return globalThis.fetch(input, init)

    const body = await readBody(init)

    // Backends have no token-count endpoint; a ~4 chars/token estimate is what
    // the harness needs for context-window bookkeeping.
    if (url.includes('/count_tokens')) {
      const chars = JSON.stringify([body.system, body.messages, body.tools]).length
      return new Response(JSON.stringify({ input_tokens: Math.ceil(chars / 4) }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const chatBody = translateRequest(body, {
      model: profile.model,
      maxTokensParam: profile.maxTokensParam,
    })
    const model = resolveModel(body.model, profile.model)

    const effortKey = `${endpoint} ${model}`
    if (chatBody.tools && toolsNeedNoReasoning.has(effortKey)) chatBody.reasoning_effort = 'none'

    let apiKey = profile.apiKey
    if (viaPlan) {
      try {
        apiKey = await chatgptAccessToken()
      } catch (err) {
        // Not a 401: the harness would answer it with "run /login", which is the Claude one.
        return errorResponse(400, err instanceof Error ? err.message : String(err))
      }
    }

    const send = () =>
      globalThis.fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify(viaPlan ? toResponsesRequest(chatBody) : chatBody),
        signal: init?.signal ?? undefined,
      })

    const requestSentAt = Date.now()
    let upstream: Response
    let detail = ''
    try {
      upstream = await send()
      if (!upstream.ok) detail = await upstream.text().catch(() => '')
      if (chatBody.tools && !chatBody.reasoning_effort && refusesToolsWithReasoning(upstream.status, detail)) {
        toolsNeedNoReasoning.add(effortKey)
        chatBody.reasoning_effort = 'none'
        upstream = await send()
        if (!upstream.ok) detail = await upstream.text().catch(() => '')
      }
    } catch (err) {
      return errorResponse(
        503,
        `${profile.label} unreachable at ${profile.baseUrl}: ${String(err)}`,
      )
    }

    if (viaPlan && !upstream.ok) return planErrorResponse(toResponsesError(parseErrorBody(detail), upstream.status))
    if (!upstream.ok || !upstream.body) {
      return errorResponse(
        upstream.status || 502,
        `${profile.label} error (${upstream.status}): ${detail.slice(0, 2000)}`,
      )
    }

    let chunks = parseSSE(upstream.body)
    if (viaPlan) {
      try {
        chunks = await openChatChunks(chunks)
      } catch (err) {
        return planErrorResponse(err)
      }
    }

    const messageId = `msg_mm_${Date.now().toString(36)}`
    const trackSpeed = isLocalBaseUrl(profile.baseUrl) && localSpeedEnabled()
    const events = toAnthropicEvents(
      chunks,
      model,
      messageId,
      trackSpeed
        ? stats => {
            const sample = buildSpeedSample({ ...stats, withTools: !!chatBody.tools?.length })
            if (sample) recordSpeedSample(sample)
          }
        : undefined,
      requestSentAt,
    )

    if (!body.stream) {
      return new Response(JSON.stringify(await collectMessage(events)), {
        headers: { 'Content-Type': 'application/json', 'x-request-id': messageId },
      })
    }

    const encoder = new TextEncoder()
    let pull: AsyncIterator<Record<string, any>> | undefined
    const stream = new ReadableStream({
      async pull(controller) {
        const { value, done } = await (pull ??= events[Symbol.asyncIterator]()).next()
        if (done) controller.close()
        else controller.enqueue(encoder.encode(encodeSSE(value)))
      },
      cancel() {
        return pull?.return?.()
      },
    })
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'x-request-id': messageId,
      },
    })
  }
}

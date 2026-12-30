/**
 * Last check before a request: every base64 image in it fits the API limits.
 *
 * Images are reduced when they enter the conversation, but one that got in at
 * full size (a transcript from before resizing worked, for instance) would make
 * the API reject the request and all the following ones: with more than 20
 * images it refuses any above 2000px. Resuming such a session repairs it here.
 */

import type {
  ImageBlockParam,
  TextBlockParam,
} from '@anthropic-ai/sdk/resources/messages.mjs'
import type { AssistantMessage, UserMessage } from '../types/message.js'
import { IMAGE_MAX_HEIGHT, IMAGE_MAX_WIDTH } from '../constants/apiLimits.js'
import { maybeResizeAndDownsampleImageBlock } from './imageResizer.js'
import { logForDebugging } from './debug.js'

type Fitted = ImageBlockParam | TextBlockParam

/** Result per image source, so each one is decoded once and not on every turn. */
const fittedBySource = new WeakMap<ImageBlockParam['source'], Fitted>()

async function fitImage(block: ImageBlockParam): Promise<Fitted> {
  if (block.source.type !== 'base64') return block
  let fitted = fittedBySource.get(block.source)
  if (!fitted) {
    try {
      const resized = (await maybeResizeAndDownsampleImageBlock(block)).block
      const unchanged =
        resized.source.type === 'base64' &&
        resized.source.data === block.source.data
      fitted = unchanged ? block : { ...block, source: resized.source }
    } catch (e) {
      logForDebugging(`Image left out of the request: ${e}`, { level: 'warn' })
      fitted = {
        type: 'text',
        text: `[image removed: it could not be resized to fit the API limits (${IMAGE_MAX_WIDTH}x${IMAGE_MAX_HEIGHT}px, 5MB)]`,
      }
    }
    fittedBySource.set(block.source, fitted)
  }
  return fitted.type === 'image' && fitted.source === block.source
    ? block
    : fitted
}

/** Messages with nothing to reduce are returned as they are, same reference. */
export async function fitImagesToApiLimits(
  messages: (UserMessage | AssistantMessage)[],
): Promise<(UserMessage | AssistantMessage)[]> {
  // One image at a time: a decoded one takes tens of MB.
  async function fitBlocks<T extends { type: string }>(
    blocks: T[],
  ): Promise<T[]> {
    const out: T[] = []
    for (const block of blocks) {
      if (block.type === 'image') {
        out.push((await fitImage(block as unknown as ImageBlockParam)) as unknown as T)
      } else if (
        block.type === 'tool_result' &&
        Array.isArray((block as { content?: unknown }).content)
      ) {
        const { content } = block as unknown as { content: { type: string }[] }
        const inner = await fitBlocks(content)
        out.push(inner === content ? block : { ...block, content: inner })
      } else {
        out.push(block)
      }
    }
    return out.some((b, i) => b !== blocks[i]) ? out : blocks
  }

  const result: (UserMessage | AssistantMessage)[] = []
  for (const msg of messages) {
    const content = msg.message.content
    if (msg.type !== 'user' || !Array.isArray(content)) {
      result.push(msg)
      continue
    }
    const fitted = await fitBlocks(content)
    result.push(
      fitted === content
        ? msg
        : ({ ...msg, message: { ...msg.message, content: fitted } } as UserMessage),
    )
  }
  return result
}

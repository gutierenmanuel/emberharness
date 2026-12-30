import { describe, expect, test } from 'bun:test'
import type { UserMessage } from '../types/message.js'
import { fitImagesToApiLimits } from './fitImages.js'
import { readImageDimensions } from './imageResizer.js'
import { createAssistantMessage, createUserMessage, normalizeMessagesForAPI } from './messages.js'
import { makeImage, reachesCap } from './testImages.js'

const image = (data: Buffer, media_type = 'image/jpeg') => ({
  type: 'image' as const,
  source: { type: 'base64' as const, media_type: media_type as 'image/jpeg', data: data.toString('base64') },
})
const toolResult = (id: string, content: unknown[]) =>
  createUserMessage({ content: [{ type: 'tool_result', tool_use_id: id, content }] as never })

type Block = { type: string; text?: string; source?: { data: string }; content?: Block[] }
const blocksOf = (m: unknown) => (m as UserMessage).message.content as unknown as Block[]
const sizeOf = (b: Block) => readImageDimensions(Buffer.from(b.source!.data, 'base64'))

describe('fitImagesToApiLimits', () => {
  test('reduce una captura gigante que ya estaba en la conversación, suelta o dentro de una herramienta', async () => {
    const big = await makeImage('jpeg', 3360, 1302)
    const out = await fitImagesToApiLimits([
      createUserMessage({ content: [{ type: 'text', text: 'mira' }, image(big)] }),
      toolResult('t1', [image(big), { type: 'text', text: 'pie' }]),
    ])
    expect(reachesCap(sizeOf(blocksOf(out[0])[1]!))).toBe(true)
    const inner = blocksOf(out[1])[0]!
    expect(inner).toMatchObject({ type: 'tool_result', tool_use_id: 't1' })
    expect(reachesCap(sizeOf(inner.content![0]!))).toBe(true)
    expect(inner.content![1]).toEqual({ type: 'text', text: 'pie' })
  })

  test('lo que ya cabe se envía tal cual, para no romper la caché de prompts', async () => {
    const small = await makeImage('jpeg', 1200, 300)
    const messages = [
      createUserMessage({ content: 'solo texto' }),
      createAssistantMessage({ content: 'vale' }),
      toolResult('t1', [image(small)]),
      createUserMessage({ content: [image(small)] }),
    ]
    const out = await fitImagesToApiLimits(messages)
    out.forEach((m, i) => expect(m).toBe(messages[i]!))
  })

  test('una imagen que no se puede leer se cambia por un texto y no tumba la petición', async () => {
    const out = await fitImagesToApiLimits([
      toolResult('t1', [image(Buffer.from('<html>esto no es una imagen, es un 404</html>'))]),
    ])
    const [block] = blocksOf(out[0])[0]!.content!
    expect(block).toMatchObject({ type: 'text' })
    expect(block!.text).toContain('image removed')
  })

  test('cada imagen se reduce una sola vez aunque la conversación se envíe en cada turno', async () => {
    const big = await makeImage('jpeg', 2400, 706)
    const history = [
      createUserMessage({ content: 'hola' }),
      createAssistantMessage({ content: 'dime' }),
      createUserMessage({ content: [image(big)] }),
    ]
    const send = async () => blocksOf((await fitImagesToApiLimits(normalizeMessagesForAPI(history))).at(-1))
    const [first, second] = [await send(), await send()]
    const pick = (blocks: Block[]) => blocks.find(b => b.type === 'image')!
    expect(reachesCap(sizeOf(pick(first)))).toBe(true)
    expect(pick(second).source).toBe(pick(first).source!)
  })
})

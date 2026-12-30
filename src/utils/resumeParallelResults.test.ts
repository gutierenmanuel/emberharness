import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { loadMessagesFromJsonlPath } from './conversationRecovery.js'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/**
 * Parallel tool calls are one assistant line per call, chained, and each result
 * hangs off its own call: only one of them is on the parentUuid chain.
 */
function transcript(resultBytes: number): string {
  const line = (n: number, parent: number | null, type: 'user' | 'assistant', message: object) =>
    JSON.stringify({
      parentUuid: parent === null ? null : uuid(parent),
      isSidechain: false,
      type,
      message,
      uuid: uuid(n),
      timestamp: new Date(1_800_000_000_000 + n * 1000).toISOString(),
      sessionId: uuid(999),
    })
  const call = (n: number, parent: number) =>
    line(n, parent, 'assistant', { id: 'msg_paralelo', type: 'message', role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${n}`, name: 'Read', input: {} }] })
  const result = (n: number, callLine: number) =>
    line(n, callLine, 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${callLine}`, content: `R${callLine} ${'x'.repeat(resultBytes)}` }] })
  return [
    line(1, null, 'user', { role: 'user', content: 'lee los tres' }),
    call(2, 1),
    call(3, 2),
    call(4, 3),
    result(5, 2),
    result(6, 4),
    result(7, 3),
    line(8, 7, 'assistant', { id: 'msg_final', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'leídos' }] }),
  ].join('\n') + '\n'
}

for (const [size, bytes] of [['pequeña', 10], ['de más de 5 MB', 3_000_000]] as const) {
  test(`al reanudar una sesión ${size} vuelven todos los resultados en paralelo`, async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'fnh-resume-')), 'sesion.jsonl')
    writeFileSync(path, transcript(bytes))
    const { messages } = await loadMessagesFromJsonlPath(path)
    const results = messages.flatMap(m =>
      m.type === 'user' && Array.isArray(m.message.content)
        ? m.message.content.flatMap(b => (b.type === 'tool_result' ? [String(b.content).slice(0, 2)] : []))
        : [],
    )
    expect(results.sort()).toEqual(['R2', 'R3', 'R4'])
  })
}

import { describe, expect, test } from 'bun:test'
import type { NormalizedMessage } from '../types/message.js'
import { INTERRUPT_MESSAGE } from '../utils/messages.js'
import { turnTotals } from './turnTotal.js'

let n = 0
const at = (s: number) => new Date(Date.UTC(2026, 11, 28, 9, 0, s)).toISOString()
const make = (type: string, block: object, s: number, extra: object) =>
  ({ type, uuid: `u${n++}`, timestamp: at(s), message: { content: [block] }, ...extra }) as unknown as NormalizedMessage
const user = (s: number, text = 'hola', extra = {}) => make('user', { type: 'text', text }, s, extra)
const says = (s: number, extra = {}) => make('assistant', { type: 'text', text: 'x' }, s, extra)
const tool = (s: number) => make('assistant', { type: 'tool_use', id: 't', name: 'Read' }, s, {})
const result = (s: number) => make('user', { type: 'tool_result', tool_use_id: 't' }, s, {})
/** Total de cada mensaje, en orden; '' donde no hay. */
const run = (list: NormalizedMessage[], finished = true) => {
  const totals = turnTotals(list, finished)
  return list.map(m => totals.get(m.uuid) ?? '')
}
const notice = { origin: { kind: 'task-notification' } }

describe('turnTotals', () => {
  test('solo la respuesta final, contando desde el mensaje de la persona', () => {
    expect(run([user(0), says(2), tool(3), result(20), says(38), user(100), says(105)])).toEqual([
      '', '', '', '', '=38s', '', '=5s',
    ])
  })

  test('mientras trabaja no sale el del turno en curso, pero sí los anteriores', () => {
    expect(run([user(0), says(5), user(10), says(12)], false)).toEqual(['', '=5s', '', ''])
  })

  test('lo que esperó en la cola cuenta desde que se envió', () => {
    expect(run([user(60, 'x', { queuedAt: at(20) }), says(70)])).toEqual(['', '=50s'])
  })

  test('turnos que no abre la persona', () => {
    expect(run([user(0), says(5), user(60, '<task-notification>', notice), says(90)])).toEqual(['', '=5s', '', ''])
    expect(run([user(0), says(5), user(60, 'x', { isMeta: true, origin: { kind: 'peer' } }), says(90)])).toEqual(['', '=5s', '', ''])
    expect(run([user(0), says(5), user(60, 'programado', { isMeta: true }), says(90)])).toEqual(['', '=5s', '', ''])
  })

  test('un aviso junto al mensaje de la persona no le quita el total', () => {
    expect(run([user(0), user(1, '<task-notification>', notice), says(9)])).toEqual(['', '', '=9s'])
  })

  test('voz de la persona', () => {
    expect(run([user(0, 'x', { origin: { kind: 'voice', mic: 'omi' } }), says(4)])).toEqual(['', '=4s'])
  })

  test('interrumpido o acabado en error', () => {
    expect(run([user(0), says(5), user(6, INTERRUPT_MESSAGE)])).toEqual(['', '', ''])
    expect(run([user(0), says(5), says(8, { isApiErrorMessage: true })])).toEqual(['', '', ''])
  })

  test('texto oculto a mitad de turno: skill y hook de parada', () => {
    const hidden = { isMeta: true }
    expect(run([user(0), tool(1), result(2), user(2, 'Base directory', hidden), says(9)]).at(-1)).toBe('=9s')
    expect(run([user(0), says(5), user(6, 'Stop hook feedback:\nx', hidden), says(12)])).toEqual(['', '', '', '=12s'])
  })

  test('un comando local no abre turno', () => {
    expect(run([user(0, '<bash-input>ls</bash-input>'), user(1, '<bash-stdout>a</bash-stdout>'), user(300, 'x', notice), says(310)]).at(-1)).toBe('')
  })

  test('--continue tras un turno cortado sin respuesta no inventa un total', () => {
    const filler = make('assistant', { type: 'text', text: 'No response requested.' }, 78, {})
    expect(run([user(0), filler])).toEqual(['', ''])
  })

  test('/goal que sigue trabajando: el total va en la respuesta final', () => {
    expect(run([user(0), says(10), user(12, 'Goal not met yet: x', { isMeta: true }), says(40)])).toEqual(['', '', '', '=40s'])
  })

  test('lo que la persona envía a mitad de turno', () => {
    const queued = (s: number) =>
      ({ type: 'attachment', uuid: `q${n++}`, timestamp: at(s + 3), attachment: { type: 'queued_command', prompt: 'x', commandMode: 'prompt', queuedAt: at(s) } }) as unknown as NormalizedMessage
    expect(run([user(0, 'x', notice), tool(2), result(3), queued(4), says(20)]).at(-1)).toBe('=16s')
    expect(run([user(0), tool(2), result(3), queued(4), says(20)]).at(-1)).toBe('=20s')
  })

  test('varios mensajes que salen juntos de la cola cuentan desde el primero', () => {
    expect(run([user(30, 'a', { queuedAt: at(0) }), user(30, 'b', { queuedAt: at(20) }), says(50)])).toEqual(['', '', '=50s'])
  })
})

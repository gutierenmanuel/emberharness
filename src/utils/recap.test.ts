import { describe, expect, test } from 'bun:test'
import {
  hasRecapSinceLastUserPrompt,
  isRealUserPrompt,
  isRecapEnabled,
  measureLastTurnWork,
  recapIdleMs,
  turnWarrantsRecap,
  type RecapMessage,
} from './recap.js'

const user = (text: string): RecapMessage => ({
  type: 'user',
  message: { content: [{ type: 'text', text }] },
})
const toolResult = (): RecapMessage => ({
  type: 'user',
  message: { content: [{ type: 'tool_result' }] },
})
const tool = (): RecapMessage => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use' }] },
})
const text = (n: number): RecapMessage => ({
  type: 'assistant',
  message: { content: [{ type: 'text', text: 'x'.repeat(n) }] },
})
const recap: RecapMessage = { type: 'system', subtype: 'away_summary' }

describe('isRealUserPrompt', () => {
  test('texto de la persona sí, tool_result y meta no', () => {
    expect(isRealUserPrompt(user('hola'))).toBe(true)
    expect(isRealUserPrompt({ type: 'user', message: { content: 'hola' } })).toBe(true)
    expect(isRealUserPrompt(toolResult())).toBe(false)
    expect(isRealUserPrompt({ ...user('x'), isMeta: true })).toBe(false)
    expect(isRealUserPrompt({ ...user('x'), isCompactSummary: true })).toBe(false)
  })
})

describe('measureLastTurnWork', () => {
  test('cuenta solo desde el último prompt real', () => {
    const msgs = [user('a'), tool(), tool(), text(10), user('b'), tool(), toolResult(), text(5)]
    expect(measureLastTurnWork(msgs)).toEqual({ toolUses: 1, assistantChars: 5 })
  })
})

describe('turnWarrantsRecap', () => {
  test('turno trivial no', () => {
    expect(turnWarrantsRecap([user('hola'), text(20)])).toBe(false)
    expect(turnWarrantsRecap([user('lee'), tool(), toolResult(), text(20)])).toBe(false)
  })
  test('dos herramientas sí', () => {
    expect(
      turnWarrantsRecap([user('haz'), tool(), toolResult(), tool(), toolResult(), text(20)]),
    ).toBe(true)
  })
  test('respuesta larga sí', () => {
    expect(turnWarrantsRecap([user('explica'), text(1500)])).toBe(true)
  })
  test('no repite si ya hay recap', () => {
    const msgs = [user('haz'), tool(), tool(), text(20), recap]
    expect(hasRecapSinceLastUserPrompt(msgs)).toBe(true)
    expect(turnWarrantsRecap(msgs)).toBe(false)
  })
  test('un recap de un turno anterior no bloquea el nuevo', () => {
    const msgs = [user('a'), tool(), tool(), text(20), recap, user('b'), tool(), tool(), text(20)]
    expect(turnWarrantsRecap(msgs)).toBe(true)
  })
  test('un system al final (local_speed) no impide el recap', () => {
    const speed: RecapMessage = { type: 'system', subtype: 'local_speed' }
    expect(turnWarrantsRecap([user('a'), tool(), tool(), text(20), speed])).toBe(true)
  })
  test('no si el último mensaje no es del asistente', () => {
    expect(turnWarrantsRecap([user('a'), tool(), tool(), toolResult()])).toBe(false)
    expect(turnWarrantsRecap([])).toBe(false)
  })
})

describe('isRecapEnabled', () => {
  test('ON por defecto', () => {
    expect(isRecapEnabled(undefined, {})).toBe(true)
    expect(isRecapEnabled(true, {})).toBe(true)
  })
  test('settings false lo apaga; la variable manda sobre settings', () => {
    expect(isRecapEnabled(false, {})).toBe(false)
    expect(isRecapEnabled(true, { FNHARNESS_RECAP: '0' })).toBe(false)
    expect(isRecapEnabled(false, { FNHARNESS_RECAP: 'on' })).toBe(true)
  })
})

describe('recapIdleMs', () => {
  test('por defecto 30 s y configurable', () => {
    expect(recapIdleMs({})).toBe(30_000)
    expect(recapIdleMs({ FNHARNESS_RECAP_IDLE_SECONDS: '2' })).toBe(2000)
    expect(recapIdleMs({ FNHARNESS_RECAP_IDLE_SECONDS: 'abc' })).toBe(30_000)
    expect(recapIdleMs({ FNHARNESS_RECAP_IDLE_SECONDS: '' })).toBe(30_000)
  })
})

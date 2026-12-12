import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { MAX_TRACE_BYTES, formatVoiceTraceLine, voiceTrace } from './voiceTrace.js'

let dir = ''
const saved = { dir: process.env.FN_VOICE_TRACE_DIR, off: process.env.FN_VOICE_TRACE }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'voztrace-'))
  process.env.FN_VOICE_TRACE_DIR = dir
  delete process.env.FN_VOICE_TRACE
})
afterEach(() => {
  for (const [k, v] of [['FN_VOICE_TRACE_DIR', saved.dir], ['FN_VOICE_TRACE', saved.off]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(dir, { recursive: true, force: true })
})

const lines = (f = 'fnharness.jsonl') => readFileSync(join(dir, f), 'utf8').trim().split('\n').map(l => JSON.parse(l))

describe('voiceTrace', () => {
  test('escribe una linea con ts_ms, comp, ev y corr', () => {
    const before = Date.now()
    voiceTrace('speak_chunk', 'm1:0', { chars: 12, fin: true })
    const [l] = lines()
    expect(l).toMatchObject({ comp: 'fnharness', ev: 'speak_chunk', corr: 'm1:0', chars: 12, fin: true })
    expect(l.ts_ms).toBeGreaterThanOrEqual(before)
    expect(l.ts_ms).toBeLessThanOrEqual(Date.now())
  })
  test('sin corr no escribe la clave y fields no pisa las reservadas', () => {
    voiceTrace('barge_in', undefined, { reason: 'barge_in', ev: 'otro', comp: 'x' })
    const [l] = lines()
    expect('corr' in l).toBe(false)
    expect(l.ev).toBe('barge_in')
    expect(l.comp).toBe('fnharness')
    expect(l.reason).toBe('barge_in')
  })
  test('FN_VOICE_TRACE=0 lo apaga', () => {
    process.env.FN_VOICE_TRACE = '0'
    voiceTrace('barge_in')
    expect(existsSync(join(dir, 'fnharness.jsonl'))).toBe(false)
  })
  test('rota a .1 al pasar el tope', () => {
    writeFileSync(join(dir, 'fnharness.jsonl'), 'x'.repeat(MAX_TRACE_BYTES))
    voiceTrace('cancel_sent', undefined, { motivo: 'barge_in' })
    expect(readFileSync(join(dir, 'fnharness.jsonl.1'), 'utf8').length).toBe(MAX_TRACE_BYTES)
    expect(lines()).toHaveLength(1)
  })
  test('nunca lanza aunque el directorio sea imposible', () => {
    process.env.FN_VOICE_TRACE_DIR = '/proc/no/existe/aqui'
    expect(() => voiceTrace('barge_in')).not.toThrow()
  })
  test('formatVoiceTraceLine es una sola linea JSON', () => {
    const s = formatVoiceTraceLine('say_sent', 'a:1', { code: 0, ms: 3 }, 5)
    expect(s.endsWith('\n')).toBe(true)
    expect(JSON.parse(s)).toEqual({ code: 0, ms: 3, ts_ms: 5, comp: 'fnharness', ev: 'say_sent', corr: 'a:1' })
  })
})

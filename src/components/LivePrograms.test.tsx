import { expect, test } from 'bun:test'
import type { LiveProgram, WaitKind } from '../utils/commandMetrics.js'
import { pickPrograms, programName } from './LivePrograms.js'

const program = (name: string, kind: WaitKind): LiveProgram => ({ name, count: 1, kind, cpuShare: 0, memBytes: 0 })
const names = (programs: LiveProgram[]) => pickPrograms(programs).shown.map(p => p.name)

test('sale quien trabaja y los que solo esperan a otro se cuentan', () => {
  const pipeline = [program('bunx', 'otro'), program('tee', 'otro'), program('tail', 'otro'), program('tsc', 'cpu')]
  expect(names(pipeline)).toEqual(['tsc'])
  expect(pickPrograms(pipeline).hidden).toBe(3)
})

test('quien trabaja va antes que quien espera algo de fuera', () => {
  expect(names([program('curl', 'red'), program('jq', 'cpu'), program('sleep', 'pausa')])).toEqual(['jq', 'curl', 'sleep'])
})

test('si todos esperan a otro, salen todos', () => {
  expect(pickPrograms([program('make', 'otro'), program('java', 'otro')])).toMatchObject({ hidden: 0 })
})

test('como mucho cinco, y el que trabaja nunca se queda fuera', () => {
  const many = [...Array.from({ length: 8 }, (_, i) => program(`p${i}`, 'red')), program('tsc', 'cpu')]
  expect(names(many)).toEqual(['tsc', 'p0', 'p1', 'p2', 'p3'])
  expect(pickPrograms(many).hidden).toBe(4)
})

test('varios procesos del mismo programa llevan cuántos son', () => {
  expect(programName({ name: 'chromium', count: 9 })).toBe('chromium ×9')
  expect(programName({ name: 'tsc', count: 1 })).toBe('tsc')
})

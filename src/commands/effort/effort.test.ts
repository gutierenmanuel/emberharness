import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  clampEffortLevel,
  effortLevelsForModel,
  isEffortLevel,
  modelSupportsEffort,
  resolveAppliedEffort,
  toPersistableEffort,
} from '../../utils/effort.js'
import { parseEffortCapability } from '../../utils/model/modelCapabilities.js'
import { effortOptions } from './effort.js'

const yes = { supported: true }
const no = { supported: false }
const ALL = ['low', 'medium', 'high', 'xhigh', 'max']

/** Ejecuta con un directorio de configuración propio, con o sin la lista de la API en caché. */
function withConfig(models?: Array<{ id: string; effort_levels?: string[] }>) {
  const saved = process.env.CLAUDE_CONFIG_DIR
  let dir = ''
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'effort-'))
    process.env.CLAUDE_CONFIG_DIR = dir
    if (models) {
      mkdirSync(join(dir, 'cache'))
      writeFileSync(join(dir, 'cache', 'model-capabilities.json'), JSON.stringify({ models, timestamp: 1 }))
    }
  })
  afterAll(() => {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = saved
    rmSync(dir, { recursive: true, force: true })
  })
}

test('parseEffortCapability lee los niveles admitidos en el orden de la API', () => {
  const effort = { ...yes, low: yes, medium: yes, high: yes, xhigh: no, max: yes }
  expect(parseEffortCapability({ capabilities: { effort } })).toEqual(['low', 'medium', 'high', 'max'])
  expect(parseEffortCapability({ capabilities: { effort: { ...no, low: no } } })).toEqual([])
  expect(parseEffortCapability({ id: 'x' })).toBeUndefined()
})

test('un nivel que el modelo no tiene baja al más cercano', () => {
  expect(clampEffortLevel('max', ['low', 'medium', 'high', 'xhigh'])).toBe('xhigh')
  expect(clampEffortLevel('xhigh', ['low', 'medium', 'high', 'max'])).toBe('high')
  expect(clampEffortLevel('low', ['low'])).toBe('low')
})

test('se guarda cualquier nivel con nombre, también max; los números y lo desconocido no', () => {
  for (const l of ALL) expect(toPersistableEffort(l as 'max')).toBe(l as 'max')
  expect(toPersistableEffort(50)).toBeUndefined()
  expect(toPersistableEffort('enorme' as 'max')).toBeUndefined()
})

describe('sin lista de la API (primer arranque)', () => {
  withConfig()
  test('reglas de reserva', () => {
    expect(effortLevelsForModel('claude-opus-5-6')).toEqual(ALL as never)
    expect(resolveAppliedEffort('claude-opus-5-6', 'max')).toBe('max')
    expect(resolveAppliedEffort('claude-opus-4-6', 'xhigh')).toBe('high')
  })
})

describe('con la lista de la API', () => {
  withConfig([
    { id: 'claude-haiku-4-5', effort_levels: [] },
    { id: 'claude-haiku-5-5', effort_levels: ALL },
    { id: 'claude-opus-9', effort_levels: ['low', 'high', 'ultra'] },
  ])
  test('manda sobre las reglas fijas', () => {
    expect(modelSupportsEffort('claude-haiku-4-5')).toBe(false)
    expect(effortLevelsForModel('claude-haiku-5-5')).toEqual(ALL as never)
  })
  test('un nivel nuevo sale en el menú, es válido y se guarda', () => {
    expect(effortOptions('claude-opus-9').map(o => o.value)).toEqual(['low', 'high', 'ultra', 'auto'])
    expect(isEffortLevel('ultra')).toBe(true)
    expect(toPersistableEffort('ultra' as 'max')).toBe('ultra' as 'max')
  })
})

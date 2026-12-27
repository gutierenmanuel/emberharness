import { describe, expect, test } from 'bun:test'
import { parseParams, pickLocal, pickNewest, planDefaults, type LocalModel } from './accountDefaults.js'

const free = { input: 0, output: 0 }
const zai = {
  'glm-5.4': { release_date: '2026-11-23', tool_call: true, cost: free },
  'glm-5.4-flash': { release_date: '2026-12-01', tool_call: true, cost: free },
  'glm-5.3': { release_date: '2026-08-14', tool_call: true, cost: free },
  'glm-6': { release_date: '2027-02-01', tool_call: true, cost: free },
  'glm-image': { release_date: '2026-12-10', tool_call: false, cost: free },
}
const venice = { 'gpt-x': { release_date: '2026-12-11', tool_call: true, cost: { input: 8, output: 40 } } }
const local = (name: string, params: number, extra: Partial<LocalModel> = {}): LocalModel => ({
  name, params, capabilities: ['tools'], hasContext: true, modifiedAt: '2026-11-21', ...extra,
})
const base = {
  catalog: { 'zai-coding-plan': { models: zai }, venice: { models: venice } },
  opus: 'claude-opus-5-6',
  settingsModel: 'claude-opus-5-6',
  local: [local('chico:32k', 1.7), local('grande:32k', 8.5)],
  today: '2026-12-27',
}

describe('accountDefaults', () => {
  test('el más nuevo, sin variantes reducidas, futuras ni sin tools', () => {
    expect(pickNewest(zai, '2026-12-27')).toEqual({ id: 'glm-5.4', paid: false })
  })

  test('si solo hay variantes reducidas, vale la más nueva; sin precio cuenta como de pago', () => {
    expect(pickNewest({ 'a-mini': { release_date: '2026-01-01', tool_call: true } }, '2026-12-27')).toEqual({ id: 'a-mini', paid: true })
    expect(pickNewest(undefined, '2026-12-27')).toBeNull()
  })

  test('local: el mayor con tools y contexto propio', () => {
    expect(
      pickLocal([local('chico:32k', 1.7), local('grande:32k', 8.5), local('sin-ctx', 30, { hasContext: false }), local('vision', 40, { capabilities: ['vision'] })]),
    ).toBe('grande:32k')
    expect([parseParams('8.5B'), parseParams('700M'), parseParams('')]).toEqual([8.5, 0.7, 0])
  })

  test('cada cuenta recibe el suyo y las de pago por token solo una sugerencia', () => {
    const plan = planDefaults({
      ...base,
      settingsModel: 'glm-5.3',
      accounts: {
        claude: { kind: 'anthropic' },
        empresa: { kind: 'anthropic', model: 'sonnet' },
        zcode: { provider: 'zai-coding-plan', model: 'glm-5.3-flash' },
        venice: { model: 'barato' },
        ollama: { model: 'chico:32k' },
      },
    })
    expect(plan.changes).toEqual([
      { account: 'claude', from: 'glm-5.3', to: 'claude-opus-5-6' },
      { account: 'empresa', from: 'sonnet', to: 'claude-opus-5-6' },
      { account: 'zcode', from: 'glm-5.3-flash', to: 'glm-5.4' },
      { account: 'ollama', from: 'chico:32k', to: 'grande:32k' },
    ])
    expect(plan.suggestions).toEqual([{ account: 'venice', from: 'barato', to: 'gpt-x' }])
  })

  test('todo al día no cambia nada y con Ollama caído se respeta lo que había', () => {
    const plan = planDefaults({
      ...base,
      local: null,
      accounts: { zcode: { provider: 'zai-coding-plan', model: 'glm-5.4' }, ollama: { model: 'chico:32k' }, raro: { provider: 'custom' } },
    })
    expect(plan.changes).toEqual([])
    expect(plan.skipped.map(s => s.account)).toEqual(['ollama', 'raro'])
  })
})

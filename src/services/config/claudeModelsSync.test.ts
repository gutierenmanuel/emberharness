import { describe, expect, test } from 'bun:test'
import { entryFromCatalog, parseClaudeId, syncClaudeModels } from './claudeModelsSync.js'

const defaults = {
  aliases: { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' },
  models: { 'claude-opus-5-5': {}, 'claude-sonnet-5-5': {}, 'claude-haiku-5-5': {}, 'claude-fable-5-1': {} },
}

const catalog = {
  'claude-opus-5-5': { release_date: '2026-09-22' },
  'claude-opus-5-6': {
    release_date: '2026-12-21',
    knowledge: '2026-10',
    cost: { input: 4, output: 20, cache_read: 0.2, cache_write: 5 },
    limit: { context: 1000000, output: 128000 },
  },
  'claude-sonnet-5-6': { release_date: '2026-12-21', cost: { input: 2, output: 10 } },
  'claude-fable-5-3': { release_date: '2026-12-22' },
  'claude-opus-4-5-20251101': { release_date: '2025-11-24' },
  'claude-3-5-haiku-latest': { release_date: '2024-10-22' },
  'claude-haiku-6': { release_date: '2027-03-01' },
}

describe('claudeModelsSync', () => {
  test('parseClaudeId solo acepta ids canónicos nuevos', () => {
    expect(parseClaudeId('claude-opus-5-6')).toEqual({ family: 'opus', major: 5, minor: 6 })
    expect(parseClaudeId('claude-opus-5')).toEqual({ family: 'opus', major: 5, minor: 0 })
    expect(parseClaudeId('claude-opus-4-5-20251101')).toBeNull()
    expect(parseClaudeId('claude-3-5-sonnet')).toBeNull()
  })

  test('entryFromCatalog traduce precios y ventana', () => {
    expect(entryFromCatalog('claude-opus-5-6', catalog['claude-opus-5-6'])).toEqual({
      tier: 'opus',
      version: '5.6',
      apiId: 'claude-opus-5-6',
      knowledgeCutoff: 'October 2026',
      contextWindow: 1000000,
      pricing: { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
    })
    expect(entryFromCatalog('claude-fable-5-3', {})?.version).toBe('5.3 Fable')
  })

  test('añade modelos nuevos y adelanta alias; ignora fechados, legacy y futuros', () => {
    const r = syncClaudeModels(defaults, null, catalog, '2026-12-25')
    expect(r.added).toEqual(['claude-fable-5-3', 'claude-opus-5-6', 'claude-sonnet-5-6'])
    expect(r.user.aliases).toEqual({ opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6' })
    expect(r.changed).toBe(true)
  })

  test('conserva lo del usuario y nunca retrasa un alias', () => {
    const user = {
      aliases: { sonnet: 'claude-sonnet-6' },
      models: { 'claude-sonnet-6': { tier: 'sonnet' }, 'claude-opus-5-6': { pricing: { input: 1, output: 2 } } },
    }
    const r = syncClaudeModels(defaults, user, catalog, '2026-12-25')
    expect((r.user.models as any)['claude-opus-5-6']).toEqual({ pricing: { input: 1, output: 2 } })
    expect((r.user.aliases as any).sonnet).toBe('claude-sonnet-6')
    expect((r.user.aliases as any).opus).toBe('claude-opus-5-6')
  })

  test('sin novedades no cambia nada', () => {
    const r1 = syncClaudeModels(defaults, null, catalog, '2026-12-25')
    const r2 = syncClaudeModels(defaults, r1.user, catalog, '2026-12-25')
    expect(r2.changed).toBe(false)
    expect(r2.user).toEqual(r1.user)
  })
})

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { ContextData } from '../../utils/analyzeContext.js'
import { generateContextSuggestions } from '../../utils/contextSuggestions.js'
import { resetAccountRoutingForTesting } from '../api/accountRouting.js'
import { resetClaudeModelsForTesting } from '../config/claudeModels.js'
import { resetProvidersForTesting } from '../config/providers.js'
import { calculateTokenWarningState, getAutoCompactThreshold } from './autoCompact.js'
import { setAutoCompactOverride } from './autoCompactOverride.js'

const ENV = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', 'CLAUDE_CODE_DISABLE_1M_CONTEXT', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS']
const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]))
let dir = ''

const reset = () => {
  setAutoCompactOverride({ kind: 'auto' })
  resetClaudeModelsForTesting()
  resetProvidersForTesting()
  resetAccountRoutingForTesting()
}

beforeEach(() => {
  for (const k of ENV) delete process.env[k]
  dir = mkdtempSync(join(tmpdir(), 'fnh-ac-'))
  process.env.CLAUDE_CONFIG_DIR = dir
  reset()
})
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  reset()
})

describe('getAutoCompactThreshold', () => {
  test('Claude models with a 1M window compact at 600k, whatever account serves them', () => {
    for (const m of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-4-6[1m]', 'claude:opus']) {
      expect([m, getAutoCompactThreshold(m)]).toEqual([m, 600_000])
    }
  })

  test('Claude models with a 200k window keep the end of their window', () => {
    expect(getAutoCompactThreshold('claude-haiku-4-5')).toBe(167_000)
  })

  test('the model decides, not the account: another family keeps the end of its 1M window', () => {
    writeFileSync(join(dir, 'providers.json'), JSON.stringify({ providers: { custom: { contextWindow: 1_000_000 } } }))
    writeFileSync(
      join(dir, 'accounts.json'),
      JSON.stringify({ accounts: { 'claude-proxy': { provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', model: 'otro-modelo' } } }),
    )
    reset()
    expect(getAutoCompactThreshold('claude-proxy:otro-modelo')).toBe(967_000)
    expect(getAutoCompactThreshold('claude-proxy:claude-opus-5-6')).toBe(600_000)
  })

  test('/autocompact wins over the 600k up to what the window allows; auto goes back', () => {
    setAutoCompactOverride({ kind: 'tokens', tokens: 800_000 })
    expect(getAutoCompactThreshold('claude-opus-5-6')).toBe(800_000)
    setAutoCompactOverride({ kind: 'tokens', tokens: 1_000_000 })
    expect(getAutoCompactThreshold('claude-opus-5-6')).toBe(967_000)
    setAutoCompactOverride({ kind: 'auto' })
    expect(getAutoCompactThreshold('claude-opus-5-6')).toBe(600_000)
  })

  test('autoCompactTokens in the user file changes it', () => {
    writeFileSync(join(dir, 'claude-models.json'), JSON.stringify({ autoCompactTokens: 400_000 }))
    resetClaudeModelsForTesting()
    expect(getAutoCompactThreshold('claude-opus-5-6')).toBe(400_000)
  })

  test('fires exactly at the threshold', () => {
    expect(calculateTokenWarningState(599_999, 'claude-opus-5-6').isAboveAutoCompactThreshold).toBe(false)
    expect(calculateTokenWarningState(600_000, 'claude-opus-5-6').isAboveAutoCompactThreshold).toBe(true)
  })
})

describe('/context near capacity', () => {
  const near = (totalTokens: number, autoCompactThreshold?: number) =>
    generateContextSuggestions({
      totalTokens,
      rawMaxTokens: 1_000_000,
      percentage: Math.round(totalTokens / 10_000),
      autoCompactThreshold,
      isAutoCompactEnabled: autoCompactThreshold !== undefined,
      memoryFiles: [],
    } as unknown as ContextData).find(s => s.title.endsWith('% full'))

  test('measured against the auto-compact threshold, not the 1M window', () => {
    expect(near(479_000, 600_000)).toBeUndefined()
    expect(near(480_000, 600_000)?.detail).toContain('at 600k tokens')
  })

  test('with auto-compact off, against the window', () => {
    expect(near(700_000)).toBeUndefined()
    expect(near(800_000)?.detail).toContain('Autocompact is disabled')
  })
})

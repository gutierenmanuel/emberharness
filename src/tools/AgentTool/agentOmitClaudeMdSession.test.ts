/**
 * Task 402: `--agent` with a light agent gets no claudeMd nor gitStatus, and
 * saving an agent from /agents keeps `omitClaudeMd`.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { setMainThreadAgentType } from '../../bootstrap/state.js'
import { updateAgentFile } from '../../components/agents/agentFileUtils.js'
import { getSystemContext, getUserContext } from '../../context.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { createFileStateCacheWithSizeLimit } from '../../utils/fileStateCache.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { buildSideQuestionFallbackParams } from '../../utils/queryContext.js'
import { isLightAgent } from './lightAgent.js'
import { parseAgentFromMarkdown } from './loadAgentsDir.js'
import { EXPLORE_AGENT } from './built-in/exploreAgent.js'

const agent = (name: string, extra: Record<string, unknown>) =>
  parseAgentFromMarkdown(
    `/tmp/agents/${name}.md`,
    '/tmp/agents',
    { name, description: 'd', ...extra },
    'prompt',
    'userSettings',
  )!

const light = agent('light', { omitClaudeMd: true })
const full = agent('full', {})

const previousKey = process.env.ANTHROPIC_API_KEY

beforeAll(() => {
  // getSystemPrompt asks for credentials; nothing is sent anywhere
  process.env.ANTHROPIC_API_KEY ??= 'sk-fake-test'
  getUserContext.cache.set(
    undefined,
    Promise.resolve({ claudeMd: 'rules', currentDate: 'today' }),
  )
  getSystemContext.cache.set(undefined, Promise.resolve({ gitStatus: 'git' }))
})

afterAll(() => {
  if (previousKey === undefined) delete process.env.ANTHROPIC_API_KEY
  setMainThreadAgentType(undefined)
  getUserContext.cache.clear?.()
  getSystemContext.cache.clear?.()
})

async function sessionContext(mainThreadAgent: string) {
  setMainThreadAgentType(mainThreadAgent)
  const appState = getDefaultAppState()
  const params = await buildSideQuestionFallbackParams({
    tools: [],
    commands: [],
    mcpClients: [],
    messages: [],
    readFileState: createFileStateCacheWithSizeLimit(10),
    getAppState: () => appState,
    setAppState: () => {},
    customSystemPrompt: undefined,
    appendSystemPrompt: undefined,
    thinkingConfig: undefined,
    agents: [light, full],
  })
  return {
    user: params.userContext,
    system: params.systemContext,
    omit: params.toolUseContext.omitClaudeMd,
  }
}

describe('omitClaudeMd in a session opened with --agent', () => {
  test('a light main agent gets neither claudeMd nor gitStatus', async () => {
    expect(await sessionContext('light')).toEqual({
      user: { currentDate: 'today' },
      system: {},
      omit: true,
    })
  })

  test('any other main agent gets both', async () => {
    expect(await sessionContext('full')).toEqual({
      user: { claudeMd: 'rules', currentDate: 'today' },
      system: { gitStatus: 'git' },
      omit: false,
    })
    expect(isLightAgent(EXPLORE_AGENT)).toBe(false)
    expect(isLightAgent(undefined)).toBe(false)
  })
})

describe('saving an agent from /agents', () => {
  let dir: string
  let previous: string | undefined

  beforeAll(async () => {
    previous = process.env.CLAUDE_CONFIG_DIR
    dir = await mkdtemp(join(tmpdir(), 'omit-save-'))
    process.env.CLAUDE_CONFIG_DIR = dir
    getClaudeConfigHomeDir.cache.clear?.()
    await Bun.write(join(dir, 'agents', 'light.md'), '')
  })

  afterAll(async () => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    getClaudeConfigHomeDir.cache.clear?.()
    await rm(dir, { recursive: true, force: true })
  })

  test('keeps omitClaudeMd only where it was', async () => {
    for (const [definition, expected] of [
      [light, true],
      [full, false],
    ] as const) {
      await updateAgentFile(
        { ...definition, filename: 'light' },
        'd',
        undefined,
        'p',
      )
      const saved = await readFile(join(dir, 'agents', 'light.md'), 'utf8')
      expect(saved.includes('\nomitClaudeMd: true\n')).toBe(expected)
    }
  })
})

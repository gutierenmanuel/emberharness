/**
 * `omitClaudeMd: true` in a custom agent (Markdown frontmatter or JSON) makes a
 * light subagent: it receives neither CLAUDE.md nor the parent's gitStatus.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { getSystemContext, getUserContext } from '../../context.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { createFileStateCacheWithSizeLimit } from '../../utils/fileStateCache.js'
import {
  type AgentDefinition,
  parseAgentFromJson,
  parseAgentFromMarkdown,
} from './loadAgentsDir.js'
import { runAgent } from './runAgent.js'

const fromMarkdown = (extra: Record<string, unknown>) =>
  parseAgentFromMarkdown(
    '/tmp/agents/light.md',
    '/tmp/agents',
    { name: 'light', description: 'd', ...extra },
    'prompt',
    'userSettings',
  )!

const fromJson = (extra: Record<string, unknown>) =>
  parseAgentFromJson('light', { description: 'd', prompt: 'p', ...extra })

beforeAll(() => {
  getUserContext.cache.set(
    undefined,
    Promise.resolve({ claudeMd: 'rules', currentDate: 'today' }),
  )
  getSystemContext.cache.set(undefined, Promise.resolve({ gitStatus: 'git' }))
})

afterAll(() => {
  getUserContext.cache.clear?.()
  getSystemContext.cache.clear?.()
})

/** Runs the agent up to the point where its context is built, then stops. */
async function contextOf(agentDefinition: AgentDefinition) {
  const stop = new Error('stop before querying the model')
  let context: { user: object; system: object } | undefined
  const appState = getDefaultAppState()
  const generator = runAgent({
    agentDefinition,
    promptMessages: [],
    toolUseContext: {
      options: {
        tools: [],
        mcpClients: [],
        mainLoopModel: 'claude-sonnet-5-5',
        agentDefinitions: { activeAgents: [], allAgents: [] },
      },
      getAppState: () => appState,
      setAppState: () => {},
      abortController: new AbortController(),
      readFileState: createFileStateCacheWithSizeLimit(10),
    } as never,
    canUseTool: (async () => ({ behavior: 'allow' })) as never,
    isAsync: false,
    querySource: 'agent:custom' as never,
    override: { systemPrompt: [] as never },
    availableTools: [],
    useExactTools: true,
    onCacheSafeParams: params => {
      context = { user: params.userContext, system: params.systemContext }
      throw stop
    },
  })
  await expect(generator.next()).rejects.toBe(stop)
  return context!
}

describe('omitClaudeMd in custom agents', () => {
  test('is read from Markdown and JSON', () => {
    expect(fromMarkdown({ omitClaudeMd: true }).omitClaudeMd).toBe(true)
    expect(fromMarkdown({ omitClaudeMd: 'true' }).omitClaudeMd).toBe(true)
    expect(fromJson({ omitClaudeMd: true })!.omitClaudeMd).toBe(true)
  })

  test('absent, false or invalid leaves the agent as before', () => {
    for (const extra of [{}, { omitClaudeMd: false }]) {
      expect(fromMarkdown(extra).omitClaudeMd).toBeUndefined()
      expect(fromJson(extra)!.omitClaudeMd).toBeUndefined()
    }
    expect(fromMarkdown({ omitClaudeMd: 'yes' }).omitClaudeMd).toBeUndefined()
    // In JSON a wrong value is ignored too, so the other agents survive
    expect(fromJson({ omitClaudeMd: 'yes' })!.omitClaudeMd).toBeUndefined()
  })

  test('an agent with it receives neither claudeMd nor gitStatus', async () => {
    for (const agent of [
      fromMarkdown({ omitClaudeMd: true }),
      fromJson({ omitClaudeMd: true })!,
    ]) {
      expect(await contextOf(agent)).toEqual({
        user: { currentDate: 'today' },
        system: {},
      })
    }
  })

  test('an agent without it receives both', async () => {
    expect(await contextOf(fromMarkdown({}))).toEqual({
      user: { claudeMd: 'rules', currentDate: 'today' },
      system: { gitStatus: 'git' },
    })
  })
})

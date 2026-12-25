/**
 * Task 401: a light agent gets no nested CLAUDE.md nor `paths:` rules when it
 * reads a file, and mistakes in `omitClaudeMd` are reported.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { getOriginalCwd, setOriginalCwd } from '../../bootstrap/state.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { getAttachments } from '../../utils/attachments.js'
import { clearMemoryFileCaches } from '../../utils/claudemd.js'
import { createFileStateCacheWithSizeLimit } from '../../utils/fileStateCache.js'
import { createSubagentContext } from '../../utils/forkedAgent.js'
import {
  type AgentDefinition,
  clearAgentDefinitionsCache,
  getAgentDefinitionsWithOverrides,
  getAgentsJsonProblems,
  parseAgentFromMarkdown,
  parseAgentsFromJson,
} from './loadAgentsDir.js'
import { runAgent } from './runAgent.js'

const previousCwd = getOriginalCwd()
let dir: string

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'omit-read-')))
  await mkdir(join(dir, '.claude', 'rules'), { recursive: true })
  await mkdir(join(dir, 'sub'))
  await writeFile(
    join(dir, '.claude', 'rules', 'r.md'),
    '---\npaths:\n  - "sub/**"\n---\nZANAHORIA-REGLA\n',
  )
  await writeFile(join(dir, 'sub', 'CLAUDE.md'), 'ZANAHORIA-ANIDADA\n')
  await writeFile(join(dir, 'sub', 'f.txt'), 'x\n')
  setOriginalCwd(dir)
  clearMemoryFileCaches()
})

afterAll(async () => {
  setOriginalCwd(previousCwd)
  clearMemoryFileCaches()
  await rm(dir, { recursive: true, force: true })
})

const markdownAgent = (extra: Record<string, unknown>) =>
  parseAgentFromMarkdown(
    '/tmp/agents/a.md',
    '/tmp/agents',
    { name: 'a', description: 'd', ...extra },
    'prompt',
    'userSettings',
  )!

/** What the subagent gets attached after reading sub/f.txt. */
async function attachedOnRead(agentDefinition: AgentDefinition) {
  const stop = new Error('stop before querying the model')
  const appState = getDefaultAppState()
  appState.toolPermissionContext.additionalWorkingDirectories.set(dir, {
    path: dir,
    source: 'session',
  })
  let context: Parameters<typeof createSubagentContext>[0] | undefined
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
      context = params.toolUseContext
      throw stop
    },
  })
  await expect(generator.next()).rejects.toBe(stop)
  context!.nestedMemoryAttachmentTriggers!.add(join(dir, 'sub', 'f.txt'))
  return JSON.stringify(
    await getAttachments(null, context!, null, [], [], 'agent:custom' as never),
  )
}

describe('omitClaudeMd when reading files', () => {
  test('a custom agent with it gets no rules nor nested CLAUDE.md', async () => {
    const attached = await attachedOnRead(markdownAgent({ omitClaudeMd: true }))
    expect(attached).not.toContain('ZANAHORIA')
  })

  test('a custom agent without it and Explore still get them', async () => {
    const { EXPLORE_AGENT } = await import('./built-in/exploreAgent.js')
    for (const agent of [markdownAgent({}), EXPLORE_AGENT]) {
      const attached = await attachedOnRead(agent)
      expect(attached).toContain('ZANAHORIA-REGLA')
      expect(attached).toContain('ZANAHORIA-ANIDADA')
    }
  })
})

describe('mistakes in omitClaudeMd', () => {
  test('are listed with the other agent definition errors', async () => {
    const agents = join(dir, '.claude', 'agents')
    await mkdir(agents, { recursive: true })
    const bad = {
      yes: 'omitClaudeMd: yes',
      one: 'omitClaudeMd: 1',
      empty: 'omitClaudeMd:',
      camel: 'omitClaudeMD: true',
      snake: 'omit_claude_md: true',
      good: 'omitClaudeMd: true',
    }
    for (const [name, line] of Object.entries(bad)) {
      await writeFile(
        join(agents, `${name}.md`),
        `---\nname: ${name}\ndescription: d\n${line}\n---\np\n`,
      )
    }
    clearAgentDefinitionsCache()
    const { failedFiles, activeAgents } =
      await getAgentDefinitionsWithOverrides(dir)
    const reported = (failedFiles ?? [])
      .filter(f => f.path.startsWith(dir))
      .map(f => f.path.slice(agents.length + 1, -3))
    expect(reported.sort()).toEqual(['camel', 'empty', 'one', 'snake', 'yes'])
    // Reported, not discarded
    expect(activeAgents.some(a => a.agentType === 'yes')).toBe(true)
    clearAgentDefinitionsCache()
  })

  test('in --agents keep every agent and are reported', () => {
    const json = {
      bad: { description: 'd', prompt: 'p', omitClaudeMd: 'yes' },
      typo: { description: 'd', prompt: 'p', omit_claude_md: true },
      ok: { description: 'd', prompt: 'p', omitClaudeMd: true },
    }
    expect(parseAgentsFromJson(json).map(a => a.agentType)).toEqual([
      'bad',
      'typo',
      'ok',
    ])
    expect(getAgentsJsonProblems(json).map(p => p.path)).toEqual([
      '--agents (bad)',
      '--agents (typo)',
    ])
  })
})

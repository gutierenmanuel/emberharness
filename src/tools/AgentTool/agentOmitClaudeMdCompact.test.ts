/**
 * Task 402: compacting and /btw must not give a light agent the rules back.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { getOriginalCwd, setOriginalCwd } from '../../bootstrap/state.js'
import { buildCacheSafeParams } from '../../commands/btw/btw.js'
import { getSystemContext, getUserContext } from '../../context.js'
import { createPostCompactFileAttachments } from '../../services/compact/compact.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { getAttachments } from '../../utils/attachments.js'
import { clearMemoryFileCaches } from '../../utils/claudemd.js'
import {
  cacheToObject,
  createFileStateCacheWithSizeLimit,
} from '../../utils/fileStateCache.js'

const previousCwd = getOriginalCwd()
const previousKey = process.env.ANTHROPIC_API_KEY
let dir: string

beforeAll(async () => {
  process.env.ANTHROPIC_API_KEY ??= 'sk-fake-test'
  dir = await realpath(await mkdtemp(join(tmpdir(), 'omit-compact-')))
  await mkdir(join(dir, '.claude', 'rules'), { recursive: true })
  await mkdir(join(dir, 'sub'))
  await writeFile(join(dir, 'CLAUDE.md'), 'PEPINO-NORMAS\n')
  await writeFile(
    join(dir, '.claude', 'rules', 'r.md'),
    '---\npaths:\n  - "sub/**"\n---\nPEPINO-REGLA\n',
  )
  await writeFile(join(dir, 'sub', 'CLAUDE.md'), 'PEPINO-ANIDADA\n')
  await writeFile(join(dir, 'sub', 'f.txt'), 'x\n')
  setOriginalCwd(dir)
  clearMemoryFileCaches()
})

afterAll(async () => {
  if (previousKey === undefined) delete process.env.ANTHROPIC_API_KEY
  setOriginalCwd(previousCwd)
  clearMemoryFileCaches()
  getUserContext.cache.clear?.()
  getSystemContext.cache.clear?.()
  await rm(dir, { recursive: true, force: true })
})

function contextFor(omitClaudeMd: boolean) {
  const appState = getDefaultAppState()
  appState.toolPermissionContext.additionalWorkingDirectories.set(dir, {
    path: dir,
    source: 'session',
  })
  return {
    omitClaudeMd,
    options: {
      tools: [],
      commands: [],
      mcpClients: [],
      mainLoopModel: 'claude-sonnet-5-5',
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    getAppState: () => appState,
    setAppState: () => {},
    abortController: new AbortController(),
    readFileState: createFileStateCacheWithSizeLimit(10),
    nestedMemoryAttachmentTriggers: new Set<string>(),
    loadedNestedMemoryPaths: new Set<string>(),
    messages: [],
  } as never as Parameters<typeof createPostCompactFileAttachments>[1]
}

const restore = async (
  state: Parameters<typeof createPostCompactFileAttachments>[0],
  omitClaudeMd: boolean,
) =>
  JSON.stringify(
    await createPostCompactFileAttachments(state, contextFor(omitClaudeMd), 5),
  )

describe('compacting a light session', () => {
  test('does not restore the rules registered at startup', async () => {
    const state = {
      [join(dir, '.claude', 'rules', 'r.md')]: {
        content: 'PEPINO-REGLA\n',
        timestamp: Date.now(),
        fromMemory: true,
      },
    }
    expect(await restore(state, true)).not.toContain('PEPINO')
    expect(await restore(state, false)).toContain('PEPINO-REGLA')
  })

  test('does not restore what a normal session attached before /resume', async () => {
    const normal = contextFor(false)
    normal.nestedMemoryAttachmentTriggers!.add(join(dir, 'sub', 'f.txt'))
    await getAttachments(null, normal, null, [], [])
    const state = cacheToObject(normal.readFileState)
    expect(Object.keys(state).length).toBe(2)
    expect(await restore(state, true)).not.toContain('PEPINO')
    expect(await restore(state, false)).toContain('PEPINO-REGLA')
  })

  test('restores a rules file the agent read with its tool', async () => {
    const state = {
      [join(dir, '.claude', 'rules', 'r.md')]: {
        content: 'PEPINO-REGLA\n',
        timestamp: Date.now(),
      },
    }
    expect(await restore(state, true)).toContain('PEPINO-REGLA')
  })
})

describe('/btw before the first message', () => {
  test('sends neither claudeMd nor gitStatus from a light session', async () => {
    getUserContext.cache.set(
      undefined,
      Promise.resolve({ claudeMd: 'rules', currentDate: 'today' }),
    )
    getSystemContext.cache.set(undefined, Promise.resolve({ gitStatus: 'git' }))
    const params = await buildCacheSafeParams(contextFor(true) as never)
    expect(params.userContext).toEqual({ currentDate: 'today' })
    expect(params.systemContext).toEqual({})
  })
})

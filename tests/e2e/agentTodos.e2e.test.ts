/**
 * Steps handed over by the launcher: `todos` of the Agent tool (the subagent
 * ticks its own list) and `--todos` (a new session starts with them loaded).
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { APP_DIR, CLI, fakeEnv, hasCli, makeSandbox } from './harness.js'
import { startTui } from './tui.js'

const PORT = 20000 + Math.floor(Math.random() * 20000)
const LOG = join(makeSandbox().cwd, 'mock.log')
let mock: ReturnType<typeof Bun.spawn>

type StoredTask = { id: string; subject: string; status: string }
function lists(configDir: string): Record<string, StoredTask[]> {
  const root = join(configDir, 'tasks')
  if (!existsSync(root)) return {}
  return Object.fromEntries(
    readdirSync(root).map(list => [
      list,
      readdirSync(join(root, list))
        .filter(f => f.endsWith('.json'))
        .sort()
        .map(f => JSON.parse(readFileSync(join(root, list, f), 'utf8')) as StoredTask),
    ]),
  )
}
async function until(ok: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (ok()) return true
    await Bun.sleep(100)
  }
  return ok()
}
const env = (configDir: string) =>
  fakeEnv(`http://127.0.0.1:${PORT}/v1`, configDir, { CLAUDE_MULTIMODEL_MODEL: 'mock-model', FNHARNESS_CONTEXT_PROFILE: 'full' })
const requests = () =>
  readFileSync(LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { tools?: string[]; all: string })

beforeAll(async () => {
  mock = Bun.spawn(['bun', 'run', join(APP_DIR, 'scripts', 'mock_openai.ts'), String(PORT)], {
    env: { ...process.env, MOCK_LOG: LOG, MOCK_TODO_STEP_MS: '1000' },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  await until(() => existsSync(LOG), 300)
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/v1/models`)).ok) return
    } catch {}
    await Bun.sleep(100)
  }
})
afterAll(() => mock.kill())

describe.skipIf(!hasCli)('todos handed over by the launcher', () => {
  test('a background subagent ticks its own list, not the session one', async () => {
    const { configDir, cwd } = makeSandbox()
    const tui = startTui(env(configDir), cwd)
    try {
      await tui.waitFor('❯')
      await Bun.sleep(1500)
      tui.line('TODOS_DEMO')
      const own = () => Object.entries(lists(configDir)).find(([list]) => list.startsWith('agent-'))?.[1] ?? []
      expect(await until(() => own().length === 3, 15_000)).toBe(true)
      expect(own().map(t => t.subject)).toEqual(['1. Leer', '2. Cambiar', '3. Probar'])
      await tui.waitFor(/[◧□] □ □ 0\/3/)
      expect(await until(() => own().every(t => t.status === 'completed'), 20_000)).toBe(true)
      expect(Object.keys(lists(configDir)).filter(list => !list.startsWith('agent-'))).toEqual([])
      const first = requests().find(r => r.all.includes('TODOS_SUB work'))!
      expect(first.tools).toContain('TaskUpdate')
      expect(first.all).toContain('#1 1. Leer\n#2 2. Cambiar\n#3 3. Probar')
    } finally {
      await tui.stop()
    }
  }, 60_000)

  test('a session opened with --todos shows them and its model knows them', async () => {
    const { configDir, cwd } = makeSandbox()
    const tui = startTui(env(configDir), cwd, 140, `${CLI} --todos '["Mirar","Arreglar"]' 'ECO: listo'`)
    try {
      await tui.waitFor('MOCK eco: listo')
      await tui.waitFor('1. Mirar')
      await tui.waitFor('2. Arreglar')
      const [tasks] = Object.values(lists(configDir))
      expect(tasks!.map(t => [t.subject, t.status])).toEqual([['1. Mirar', 'pending'], ['2. Arreglar', 'pending']])
      expect(requests().some(r => r.all.includes('ECO: listo') && r.all.includes('#1 1. Mirar\n#2 2. Arreglar'))).toBe(true)
    } finally {
      await tui.stop()
    }
  }, 60_000)

  test('a terminal this session launched is listed with its squares', async () => {
    const { configDir, cwd } = makeSandbox()
    const mother = startTui(env(configDir), cwd)
    try {
      await mother.waitFor('❯')
      const sessions = join(configDir, 'sessions')
      const socket = () => existsSync(sessions) ? readdirSync(sessions).map(f => (JSON.parse(readFileSync(join(sessions, f), 'utf8')) as { messagingSocketPath?: string }).messagingSocketPath).find(Boolean) : undefined
      expect(await until(() => socket() !== undefined, 15_000)).toBe(true)
      const child = startTui({ ...env(configDir), CLAUDE_CODE_MESSAGING_SOCKET: socket() }, cwd, 140, `${CLI} --todos '["Mirar","Arreglar"]'`)
      try {
        await mother.waitFor(/◯ terminal \([^)]+\).*□ □ 0\/2/, 30_000)
      } finally {
        await child.stop()
      }
    } finally {
      await mother.stop()
    }
  }, 90_000)

  test('a broken --todos stops the launch with the reason', async () => {
    const { configDir, cwd } = makeSandbox()
    const proc = Bun.spawn(['script', '-qec', `${CLI} --todos '["Mirar"'`, '/dev/null'], { cwd, env: env(configDir), stdout: 'pipe', stderr: 'pipe' })
    const out = await new Response(proc.stdout).text()
    expect(await proc.exited).toBe(1)
    expect(out).toContain('--todos is not valid JSON')
  }, 30_000)
})

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Tools } from '../Tool.js'
// Loaded first so the Agent tool module graph initialises in app order.
import '../tools.js'
import { withTodoTools } from '../tools/AgentTool/agentToolUtils.js'
import { TaskListTool } from '../tools/TaskListTool/TaskListTool.js'
import { TaskUpdateTool } from '../tools/TaskUpdateTool/TaskUpdateTool.js'
import {
  createTodos,
  getAgentTaskListId,
  getContextTaskListId,
  getTaskListId,
  listTasks,
} from './tasks.js'
import { handOffTodos, parseTodosFlag } from './todoHandoff.js'

const saved = { config: process.env.CLAUDE_CONFIG_DIR, tasks: process.env.CLAUDE_CODE_ENABLE_TASKS }
const dir = mkdtempSync(join(tmpdir(), 'todos-'))

beforeAll(() => {
  process.env.CLAUDE_CONFIG_DIR = dir
  process.env.CLAUDE_CODE_ENABLE_TASKS = '1'
})
afterAll(() => {
  if (saved.config === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = saved.config
  if (saved.tasks === undefined) delete process.env.CLAUDE_CODE_ENABLE_TASKS
  else process.env.CLAUDE_CODE_ENABLE_TASKS = saved.tasks
  rmSync(dir, { recursive: true, force: true })
})

/** Tool context of the agent `id`; `row` says whether it has a row in the panel. */
function context(id: string | undefined, row: boolean) {
  const changes: unknown[] = []
  return {
    changes,
    ctx: {
      agentId: id,
      getAppState: () => ({ tasks: id && row ? { [id]: { type: 'local_agent' } } : {} }),
      setAppState: (f: unknown) => changes.push(f),
    } as never,
  }
}

describe('whose list the Task tools write to', () => {
  test('an agent with a panel row has its own; the session and forked skills share the session list', () => {
    expect(getContextTaskListId(context('a1', true).ctx)).toBe(getAgentTaskListId('a1'))
    expect(getContextTaskListId(context('a1', false).ctx)).toBe(getTaskListId())
    expect(getContextTaskListId(context(undefined, false).ctx)).toBe(getTaskListId())
  })

  test('a subagent ticks its own step: the session list and view stay as they were', async () => {
    await createTodos(getTaskListId(), ['De la madre'])
    await createTodos(getAgentTaskListId('a2'), ['Leer', 'Cambiar'])
    const { ctx, changes } = context('a2', true)
    const res = await TaskUpdateTool.call({ taskId: '1', status: 'completed' }, ctx, undefined as never, undefined as never)
    expect(res.data.success).toBe(true)
    const own = await listTasks(getAgentTaskListId('a2'))
    expect(own.find(t => t.id === '1')?.status).toBe('completed')
    expect((await listTasks(getTaskListId()))[0]?.status).toBe('pending')
    expect(changes).toEqual([])
    const seen = await TaskListTool.call({}, ctx, undefined as never, undefined as never)
    expect(seen.data.tasks.map(t => t.subject).sort()).toEqual(['1. Leer', '2. Cambiar'])
  })
})

describe('handing the steps over', () => {
  test('loads them in order, numbered, and tells the agent how to tick them', async () => {
    const text = await handOffTodos('lista-a', ['Leer el encargo', '2. Hacer el cambio'])
    expect(text).toContain('#1 1. Leer el encargo\n#2 2. Hacer el cambio')
    expect(text).toContain('TaskUpdate')
    const tasks = await listTasks('lista-a')
    expect(tasks.map(t => [t.id, t.status]).sort()).toEqual([['1', 'pending'], ['2', 'pending']])
  })

  test('on a list already in use it names the real ids', async () => {
    await createTodos('lista-b', ['Previa'])
    expect(await handOffTodos('lista-b', ['Nueva'])).toContain('#2 1. Nueva')
  })

  test('without task tools the steps travel as text and nothing is created', async () => {
    const text = await handOffTodos(undefined, ['Leer', 'Cambiar'])
    expect(text).toBe('Steps of this job, in order:\n- Leer\n- Cambiar')
  })
})

describe('tools of an agent with its own list', () => {
  const tool = (name: string) => ({ name, shouldDefer: true })
  const pool = ['Read', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate'].map(tool) as unknown as Tools

  test('a read-only agent gets the three it needs, with TaskUpdate already loaded', () => {
    const out = withTodoTools([tool('Read')] as unknown as Tools, pool)
    expect(out.map(t => t.name)).toEqual(['Read', 'TaskCreate', 'TaskList', 'TaskUpdate'])
    expect(out.filter(t => t.alwaysLoad).map(t => t.name)).toEqual(['TaskUpdate'])
  })
  test('no duplicates when it already had them', () => {
    expect(withTodoTools(pool, pool).filter(t => t.name === 'TaskUpdate')).toHaveLength(1)
  })
})

describe('--todos value', () => {
  test('a JSON array or one step per line', () => {
    expect(parseTodosFlag('["Leer", "Cambiar"]')).toEqual(['Leer', 'Cambiar'])
    expect(parseTodosFlag('Leer\n\n  Cambiar \n')).toEqual(['Leer', 'Cambiar'])
  })
  test('broken JSON and other shapes are refused', () => {
    expect(() => parseTodosFlag('["Leer"')).toThrow('not valid JSON')
    expect(() => parseTodosFlag('[1, 2]')).toThrow('array of strings')
  })
})

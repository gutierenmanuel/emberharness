import { describe, expect, test } from 'bun:test'
import type { Task } from '../utils/tasks.js'
import type { Peer } from '../utils/udsClient.js'
import { childTerminal } from './useChildTerminals.js'

const peer: Peer = {
  pid: 7,
  address: 'uds:/tmp/7.sock',
  isSelf: false,
  isParent: false,
  isChild: true,
  alias: 'loro rojo',
  emoji: '🦜',
  account: 'claude',
  cwd: '/home/yo/notas',
  startedAt: 1000,
}
const task = (id: string, status: Task['status']): Task => ({ id, subject: `${id}. Paso`, description: '', status, blocks: [], blockedBy: [] })

describe('sessions launched by this one, as rows of the panel', () => {
  test('named by its alias, with the step it is on', () => {
    expect(childTerminal(peer, [task('1', 'completed'), task('2', 'in_progress'), task('3', 'pending')])).toEqual({
      pid: 7,
      alias: '🦜 loro rojo',
      account: 'claude',
      startedAt: 1000,
      step: '2. Paso',
      todos: { done: 1, active: 1, total: 3 },
    })
  })
  test('between steps it names the next one, whatever order the files come in', () => {
    expect(childTerminal(peer, [task('10', 'pending'), task('2', 'pending'), task('1', 'completed')])?.step).toBe('2. Paso')
    expect(childTerminal(peer, [task('1', 'completed')])?.step).toBe('notas')
  })
  test('without a task list, or when another session launched it, there is no row', () => {
    expect(childTerminal(peer, [])).toBeUndefined()
    expect(childTerminal({ ...peer, isChild: false }, [task('1', 'pending')])).toBeUndefined()
  })
})

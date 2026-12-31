import { useEffect, useState } from 'react'
import {
  getAgentTaskListId,
  listTasks,
  onTasksUpdated,
  type Task,
} from '../utils/tasks.js'

/**
 * Own task lists of the given subagents by agent id, read again whenever one
 * of them ticks a step. Subagents run in this process, so its signal is enough.
 */
export function useAgentTaskLists(
  agentIds: readonly string[],
): ReadonlyMap<string, Task[]> {
  const [lists, setLists] = useState<ReadonlyMap<string, Task[]>>(new Map())
  const key = agentIds.join(' ')
  useEffect(() => {
    if (!key) return
    const ids = key.split(' ')
    let latest = 0
    const read = async (): Promise<void> => {
      const mine = ++latest
      const tasks = await Promise.all(
        ids.map(id => listTasks(getAgentTaskListId(id))),
      )
      // Skipped when a newer read started, or after unmounting.
      if (mine === latest) setLists(new Map(ids.map((id, i) => [id, tasks[i]!])))
    }
    void read()
    const unsubscribe = onTasksUpdated(() => void read())
    return () => {
      latest = -1
      unsubscribe()
    }
  }, [key])
  return lists
}

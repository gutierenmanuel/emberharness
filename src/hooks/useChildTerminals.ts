import { basename } from 'path'
import { useEffect, useState } from 'react'
import { type TodoProgress, todoProgress } from '../components/agentPanelRow.js'
import { listTasks, type Task } from '../utils/tasks.js'
import { listPeers, type Peer } from '../utils/udsClient.js'

/** A session launched by this one that is working through its task list. */
export type ChildTerminal = {
  pid: number
  /** Spoken alias, the name to talk to it by. */
  alias: string
  account?: string
  startedAt: number
  /** Step it is on, or the next one; its folder when none is left. */
  step: string
  todos: TodoProgress
}

const POLL_MS = 1500
/** Slower while there are none: every open session runs this. */
const IDLE_POLL_MS = 5000

export function childTerminal(
  peer: Peer,
  tasks: readonly Task[],
): ChildTerminal | undefined {
  const todos = todoProgress(tasks)
  if (!peer.isChild || !todos) return undefined
  const inOrder = [...tasks].sort((a, b) => Number(a.id) - Number(b.id))
  const step =
    inOrder.find(t => t.status === 'in_progress') ??
    inOrder.find(t => t.status === 'pending')
  return {
    pid: peer.pid,
    alias: [peer.emoji, peer.alias ?? peer.name ?? `pid ${peer.pid}`].filter(Boolean).join(' '),
    account: peer.account,
    startedAt: peer.startedAt ?? Date.now(),
    step: step?.subject ?? basename(peer.cwd ?? ''),
    todos,
  }
}

async function readChildTerminals(): Promise<ChildTerminal[]> {
  const children = (await listPeers()).filter(p => p.isChild && p.sessionId)
  const terminals = await Promise.all(
    children.map(async p => childTerminal(p, await listTasks(p.sessionId!))),
  )
  return terminals.filter(t => t !== undefined)
}

/** They are other processes, so their lists are polled. */
export function useChildTerminals(): readonly ChildTerminal[] {
  const [terminals, setTerminals] = useState<readonly ChildTerminal[]>([])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let cancelled = false
    const poll = async (): Promise<void> => {
      const found = await readChildTerminals()
      if (cancelled) return
      setTerminals(prev => (prev.length === 0 && found.length === 0 ? prev : found))
      timer = setTimeout(poll, found.length > 0 ? POLL_MS : IDLE_POLL_MS)
      timer.unref()
    }
    void poll()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [])
  return terminals
}

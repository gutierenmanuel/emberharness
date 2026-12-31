import { describe, expect, test } from 'bun:test'
import { agentModelSpec, layoutAgentRow, selectionHint, todoProgress, todoSquares, type AgentRowInput } from './agentPanelRow.js'

const w = (s: string) => [...s].length
const cut = (s: string, max: number) => (w(s) <= max ? s : max <= 0 ? '' : [...s].slice(0, max - 1).join('') + '…')
const base: AgentRowInput = {
  label: 'Explore',
  description: 'Count .ts files in src/',
  selected: false,
  viewed: false,
  running: true,
  elapsed: '7s',
  tokens: '16.9k',
  columns: 120,
}
const line = (i: AgentRowInput) => {
  const p = layoutAgentRow(i, w, cut)
  const squares = p.todos ? `${p.todos.done}${p.todos.active}${p.todos.pending}${p.todos.count}  ` : ''
  return p.head + p.description + p.gap + squares + p.right
}

describe('layoutAgentRow', () => {
  test('an agent on another account shows it after the label', () => {
    const l = line({ ...base, account: 'qwen36' })
    expect(l.startsWith('  ◯ Explore [qwen36]  Count .ts files in src/')).toBe(true)
    expect(w(l)).toBe(118)
  })
  test('idle row aligns time and tokens to the right edge', () => {
    const l = line(base)
    expect(l.startsWith('  ◯ Explore  Count .ts files in src/')).toBe(true)
    expect(l.endsWith('7s · ↓ 16.9k tokens')).toBe(true)
    expect(w(l)).toBe(118)
  })
  test('selected row uses the pointer and shows the stop hint', () => {
    const l = line({ ...base, selected: true })
    expect(l.startsWith('❯ ◯ Explore')).toBe(true)
    expect(l.endsWith('Enter to view · x to stop')).toBe(true)
  })
  test('viewed row uses a filled bullet and no hint', () => {
    const l = line({ ...base, selected: true, viewed: true })
    expect(l).toContain('● Explore')
    expect(l).not.toContain('Enter to view')
  })
  test('finished agent offers clear instead of stop', () => {
    expect(selectionHint(false, false)).toBe('Enter to view · x to clear')
  })
  test('long descriptions are truncated so the row never overflows', () => {
    const l = line({ ...base, description: 'x'.repeat(300), columns: 80 })
    expect(w(l)).toBeLessThanOrEqual(78)
    expect(l).toContain('…')
    expect(l.endsWith('7s · ↓ 16.9k tokens')).toBe(true)
  })
  test('queued messages and no tokens', () => {
    const l = line({ ...base, tokens: undefined, queued: 2 })
    expect(l.endsWith('7s · 2 queued')).toBe(true)
  })
})

describe('agent rows always show name, account and resolved model', () => {
  test('agentModelSpec: routed agent shows its account; unrouted, the session account with the resolved id', () => {
    expect(agentModelSpec('zcode:glm-5.3-flash', { accountId: 'zcode', model: 'glm-5.3-flash' }, 'claude')).toBe('zcode:glm-5.3-flash')
    expect(agentModelSpec('claude-sonnet-5-5', null, 'claude')).toBe('claude:claude-sonnet-5-5')
    expect(agentModelSpec('claude:claude-haiku-4-5', { accountId: 'claude', model: 'claude-haiku-4-5' }, 'claude')).toBe('claude:claude-haiku-4-5')
    expect(agentModelSpec(undefined, null, 'claude')).toBeUndefined()
  })

  test('row format: name · cuenta:modelo · description, also for the session account', () => {
    const l = line({ ...base, label: 'lab-operator', model: 'zcode:glm-5.3-flash', description: 'Mapa mejoras NVIDIA' })
    expect(l.startsWith('  ◯ lab-operator · zcode:glm-5.3-flash · Mapa mejoras NVIDIA')).toBe(true)
    const same = line({ ...base, label: 'general-purpose', model: 'claude:claude-sonnet-5-5', description: 'Plan fork' })
    expect(same.startsWith('  ◯ general-purpose · claude:claude-sonnet-5-5 · Plan fork')).toBe(true)
  })

  test('the alias follows the agent type when it differs', () => {
    const l = line({ ...base, label: 'Explore', alias: 'buscador', model: 'claude:claude-haiku-4-5' })
    expect(l).toContain('◯ Explore (buscador) · claude:claude-haiku-4-5 · Count')
    expect(line({ ...base, label: 'Explore', alias: 'Explore', model: 'claude:x' })).not.toContain('(Explore)')
  })

  test('the account label is shown when it fits and dropped before the description is squeezed', () => {
    const wide = line({ ...base, label: 'lab-operator', model: 'zcode:glm-5.3-flash', accountLabel: 'Z.ai Coding', columns: 140 })
    expect(wide).toContain('lab-operator · zcode:glm-5.3-flash (Z.ai Coding) · Count .ts files in src/')
    const narrow = line({ ...base, label: 'lab-operator', model: 'zcode:glm-5.3-flash', accountLabel: 'Z.ai Coding', description: 'x'.repeat(200), columns: 90 })
    expect(narrow).not.toContain('Z.ai Coding')
  })

  test('only the description is truncated: name, account and model survive a narrow terminal', () => {
    const l = line({ ...base, label: 'lab-operator', model: 'zcode:glm-5.3-flash', description: 'y'.repeat(300), columns: 70 })
    expect(l.startsWith('  ◯ lab-operator · zcode:glm-5.3-flash · ')).toBe(true)
    expect(l).toContain('…')
    expect(w(l)).toBeLessThanOrEqual(68)
    expect(l.endsWith('7s · ↓ 16.9k tokens')).toBe(true)
  })
})

describe('squares of an agent with its own task list', () => {
  const draw = (done: number, active: number, total: number) => {
    const s = todoSquares({ done, active, total })
    return s.done + s.active + s.pending + s.count
  }

  test('one per step, filled from the left as they are ticked', () => {
    expect(draw(0, 0, 3)).toBe('□ □ □ 0/3')
    expect(draw(0, 1, 3)).toBe('◧ □ □ 0/3')
    expect(draw(2, 1, 5)).toBe('■ ■ ◧ □ □ 2/5')
    expect(draw(3, 0, 3)).toBe('■ ■ ■ 3/3')
  })

  test('a long list is scaled and never looks finished before it is', () => {
    expect(draw(12, 1, 24)).toBe('■ ■ ■ ■ ◧ □ □ □ 12/24')
    expect(draw(23, 0, 24)).toBe('■ ■ ■ ■ ■ ■ ■ □ 23/24')
    expect(draw(23, 1, 24)).toBe('■ ■ ■ ■ ■ ■ ■ ◧ 23/24')
    expect(draw(24, 0, 24)).toBe('■ ■ ■ ■ ■ ■ ■ ■ 24/24')
  })

  test('progress is counted by status, and no list means no squares', () => {
    expect(todoProgress([{ status: 'completed' }, { status: 'in_progress' }, { status: 'pending' }])).toEqual({ done: 1, active: 1, total: 3 })
    expect(todoProgress([])).toBeUndefined()
    expect(line(base)).not.toMatch(/[■◧□]/)
  })

  const todos = { done: 2, active: 1, total: 5 }

  test('they sit right before the time and the row keeps its width', () => {
    const l = line({ ...base, model: 'claude:haiku', todos })
    expect(l).toContain('◯ Explore · claude:haiku · Count .ts files in src/')
    expect(l.endsWith('  ■ ■ ◧ □ □ 2/5  7s · ↓ 16.9k tokens')).toBe(true)
    expect(w(l)).toBe(118)
  })

  test('a narrow terminal drops the count first and then the squares, never overflowing', () => {
    const at = (columns: number) => line({ ...base, model: 'claude:haiku', todos, columns })
    expect(at(80)).toContain('■ ■ ◧ □ □   7s')
    expect(at(80)).not.toContain('2/5')
    expect(at(60)).not.toContain('■')
    for (const columns of [120, 90, 80, 64, 60, 52]) expect(w(at(columns))).toBeLessThanOrEqual(columns - 2)
  })
})

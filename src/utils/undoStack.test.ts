import { describe, expect, test } from 'bun:test'
import {
  UNDO_MAX_STEPS,
  canRedo,
  canUndo,
  classifyEdit,
  emptyUndoStack,
  recordEdit,
  redoStep,
  undoStep,
  type UndoEntry,
  type UndoStack,
} from './undoStack.js'

const e = (text: string, cursorOffset = text.length): UndoEntry<object> => ({ text, cursorOffset, pastedContents: {} })

/** Simula teclear `typed` carácter a carácter desde `start`, `gapMs` entre pulsaciones. */
function typeChars(stack: UndoStack<object>, start: string, typed: string, t0: number, gapMs: number) {
  let text = start
  let now = t0
  for (const ch of typed) {
    const next = text + ch
    stack = recordEdit(stack, e(text), next, now)
    text = next
    now += gapMs
  }
  return { stack, text, now }
}

describe('classifyEdit', () => {
  test('un carácter es teclear; un espacio abre frontera', () => {
    expect(classifyEdit('a', 'ab')).toEqual({ kind: 'type', boundary: false })
    expect(classifyEdit('a', 'a ')).toEqual({ kind: 'type', boundary: true })
    expect(classifyEdit('ab', 'axb')).toEqual({ kind: 'type', boundary: false })
    expect(classifyEdit('ab', 'a\nb')).toEqual({ kind: 'type', boundary: true })
  })
  test('borrar un carácter es delete; pegar o borrar varios es discreto', () => {
    expect(classifyEdit('ab', 'a')).toEqual({ kind: 'delete', boundary: false })
    expect(classifyEdit('ab', 'abcdef').kind).toBe('discrete')
    expect(classifyEdit('abcdef', 'a').kind).toBe('discrete')
  })
})

describe('agrupación', () => {
  test('teclear una palabra seguida es un solo paso', () => {
    const { stack } = typeChars(emptyUndoStack<object>(), '', 'hola', 1000, 50)
    expect(stack.past).toHaveLength(1)
    expect(stack.past[0]!.text).toBe('')
  })

  test('el espacio abre grupo y la palabra siguiente se une a él', () => {
    const a = typeChars(emptyUndoStack<object>(), '', 'hola', 1000, 50)
    const b = typeChars(a.stack, a.text, ' mundo', a.now, 50)
    expect(b.stack.past.map(p => p.text)).toEqual(['', 'hola'])
    const r1 = undoStep(b.stack, e(b.text))
    expect(r1.entry!.text).toBe('hola')
    const r2 = undoStep(r1.stack, e('hola'))
    expect(r2.entry!.text).toBe('')
    expect(canUndo(r2.stack)).toBe(false)
  })

  test('una pausa abre grupo nuevo', () => {
    const a = typeChars(emptyUndoStack<object>(), '', 'ab', 1000, 50)
    const b = typeChars(a.stack, a.text, 'cd', a.now + 2000, 50)
    expect(b.stack.past.map(p => p.text)).toEqual(['', 'ab'])
  })

  test('pasar de teclear a borrar abre grupo nuevo', () => {
    const a = typeChars(emptyUndoStack<object>(), '', 'abc', 1000, 50)
    const s = recordEdit(a.stack, e('abc'), 'ab', a.now)
    expect(s.past.map(p => p.text)).toEqual(['', 'abc'])
  })

  test('una edición discreta (sin texto resultante) siempre abre paso propio', () => {
    let s = emptyUndoStack<object>()
    s = recordEdit(s, e('uno'), undefined, 1000)
    s = recordEdit(s, e('uno dos'), undefined, 1001)
    expect(s.past.map(p => p.text)).toEqual(['uno', 'uno dos'])
  })

  test('un cambio nulo no registra nada', () => {
    const s = recordEdit(emptyUndoStack<object>(), e('x'), 'x', 5)
    expect(canUndo(s)).toBe(false)
  })
})

describe('deshacer y rehacer', () => {
  test('sin historial no hay nada que deshacer ni rehacer', () => {
    const s = emptyUndoStack<object>()
    expect(undoStep(s, e('')).entry).toBeUndefined()
    expect(redoStep(s, e('')).entry).toBeUndefined()
    expect(canUndo(s)).toBe(false)
    expect(canRedo(s)).toBe(false)
  })

  test('deshacer devuelve el estado previo con su cursor y rehacer vuelve al actual', () => {
    let s = emptyUndoStack<object>()
    s = recordEdit(s, e('hola', 2), undefined, 1000)
    const u = undoStep(s, e('hola mundo'))
    expect(u.entry).toEqual(e('hola', 2))
    expect(canRedo(u.stack)).toBe(true)
    const r = redoStep(u.stack, e('hola', 2))
    expect(r.entry!.text).toBe('hola mundo')
    expect(canUndo(r.stack)).toBe(true)
    expect(canRedo(r.stack)).toBe(false)
  })

  test('una edición nueva descarta el futuro', () => {
    let s = emptyUndoStack<object>()
    s = recordEdit(s, e('a'), undefined, 1000)
    const u = undoStep(s, e('ab'))
    expect(canRedo(u.stack)).toBe(true)
    const s2 = recordEdit(u.stack, e('a'), 'ax', 5000)
    expect(canRedo(s2)).toBe(false)
  })

  test('tras deshacer, lo siguiente que se teclea abre grupo nuevo', () => {
    const a = typeChars(emptyUndoStack<object>(), '', 'abc', 1000, 50)
    const u = undoStep(a.stack, e('abc'))
    const s = recordEdit(u.stack, e(''), 'x', a.now + 10)
    expect(s.past).toHaveLength(1)
    expect(s.lastKind).toBe('type')
  })

  test('los pegados viajan con el estado', () => {
    const pasted = { 1: { id: 1, type: 'text', content: 'zz' } }
    let s = emptyUndoStack<object>()
    s = recordEdit(s, { text: 'x', cursorOffset: 1, pastedContents: pasted }, undefined, 1)
    expect(undoStep(s, e('x [Pasted]')).entry!.pastedContents).toBe(pasted)
  })
})

describe('tope', () => {
  test('conserva como mucho 100 pasos (los más recientes)', () => {
    let s = emptyUndoStack<object>()
    for (let i = 0; i < UNDO_MAX_STEPS + 40; i++) s = recordEdit(s, e(`t${i}`), undefined, i)
    expect(s.past).toHaveLength(UNDO_MAX_STEPS)
    expect(s.past[0]!.text).toBe('t40')
    expect(s.past.at(-1)!.text).toBe(`t${UNDO_MAX_STEPS + 39}`)
  })
})

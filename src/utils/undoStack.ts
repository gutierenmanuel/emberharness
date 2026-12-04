/**
 * Pila de deshacer/rehacer del texto del prompt (pura, sin React).
 *
 * Cada entrada es el estado del editor (texto, cursor y pegados) ANTES de una
 * edición. Las ediciones se agrupan para que un Ctrl+Z deshaga "una palabra" y no
 * una letra: teclear seguido es un solo grupo, y se abre uno nuevo al cruzar un
 * límite de palabra (espacio, salto de línea), al cambiar de teclear a borrar (o a
 * la inversa), tras una pausa, o ante una edición no tecleada (pegado, borrar
 * varios caracteres, insertar una mención…).
 */

export const UNDO_MAX_STEPS = 100
export const UNDO_PAUSE_MS = 700

export type UndoEntry<P> = {
  text: string
  cursorOffset: number
  pastedContents: P
}

type EditKind = 'type' | 'delete' | 'discrete'

export type UndoStack<P> = {
  /** Estados anteriores; el último es al que vuelve el siguiente deshacer. */
  readonly past: readonly UndoEntry<P>[]
  /** Estados deshechos; el último es al que vuelve el siguiente rehacer. */
  readonly future: readonly UndoEntry<P>[]
  /** Instante de la última edición registrada (también las agrupadas). */
  readonly lastEditAt: number
  /** Tipo de la última edición, o null si no hay grupo abierto (tras deshacer). */
  readonly lastKind: EditKind | null
}

export function emptyUndoStack<P>(): UndoStack<P> {
  return { past: [], future: [], lastEditAt: 0, lastKind: null }
}

export const canUndo = (s: UndoStack<unknown>): boolean => s.past.length > 0
export const canRedo = (s: UndoStack<unknown>): boolean => s.future.length > 0

/**
 * Clasifica una edición por el texto antes y después. `boundary` marca el
 * carácter separador (espacio, salto de línea): abre grupo nuevo, pero la palabra
 * que sigue se une a él, de modo que deshacer quita "espacio + palabra".
 */
export function classifyEdit(
  prev: string,
  next: string,
): { kind: EditKind; boundary: boolean } {
  const grew = next.length - prev.length
  if (grew === 1) {
    return { kind: 'type', boundary: /\s/.test(insertedChar(prev, next)) }
  }
  if (grew === -1) return { kind: 'delete', boundary: false }
  return { kind: 'discrete', boundary: false }
}

function insertedChar(prev: string, next: string): string {
  let i = 0
  while (i < prev.length && prev[i] === next[i]) i++
  return next[i] ?? ''
}

/**
 * Registra el estado `before` justo antes de cambiarlo a `afterText`. Sin
 * `afterText` la edición se considera discreta (siempre abre grupo nuevo).
 */
export function recordEdit<P>(
  stack: UndoStack<P>,
  before: UndoEntry<P>,
  afterText: string | undefined,
  now: number,
  opts: { maxSteps?: number; pauseMs?: number } = {},
): UndoStack<P> {
  const maxSteps = opts.maxSteps ?? UNDO_MAX_STEPS
  const pauseMs = opts.pauseMs ?? UNDO_PAUSE_MS
  if (afterText !== undefined && afterText === before.text) return stack

  const { kind, boundary } =
    afterText === undefined
      ? { kind: 'discrete' as EditKind, boundary: false }
      : classifyEdit(before.text, afterText)
  const continuesGroup =
    kind !== 'discrete' &&
    !boundary &&
    stack.lastKind === kind &&
    stack.past.length > 0 &&
    now - stack.lastEditAt < pauseMs

  // Una edición nueva invalida lo que se había deshecho.
  if (continuesGroup) {
    return { ...stack, future: [], lastEditAt: now }
  }
  const top = stack.past[stack.past.length - 1]
  const dup = top !== undefined && top.text === before.text && kind === 'discrete'
  const past = dup ? stack.past : [...stack.past, before]
  return {
    past: past.length > maxSteps ? past.slice(past.length - maxSteps) : past,
    future: [],
    lastEditAt: now,
    // un discreto cierra el grupo: lo siguiente que se teclee abre uno nuevo
    lastKind: kind === 'discrete' ? null : kind,
  }
}

export type UndoResult<P> = { stack: UndoStack<P>; entry: UndoEntry<P> | undefined }

/** Deshace un paso. `current` es el estado actual (pasa a poder rehacerse). */
export function undoStep<P>(stack: UndoStack<P>, current: UndoEntry<P>): UndoResult<P> {
  const entry = stack.past[stack.past.length - 1]
  if (!entry) return { stack, entry: undefined }
  return {
    entry,
    stack: {
      past: stack.past.slice(0, -1),
      future: [...stack.future, current],
      lastEditAt: 0,
      lastKind: null,
    },
  }
}

/** Rehace un paso. `current` es el estado actual (pasa a poder deshacerse). */
export function redoStep<P>(stack: UndoStack<P>, current: UndoEntry<P>): UndoResult<P> {
  const entry = stack.future[stack.future.length - 1]
  if (!entry) return { stack, entry: undefined }
  return {
    entry,
    stack: {
      past: [...stack.past, current],
      future: stack.future.slice(0, -1),
      lastEditAt: 0,
      lastKind: null,
    },
  }
}

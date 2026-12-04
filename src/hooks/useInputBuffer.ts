import { useCallback, useRef, useState } from 'react'
import type { PastedContent } from '../utils/config.js'
import {
  canRedo as stackCanRedo,
  canUndo as stackCanUndo,
  emptyUndoStack,
  recordEdit,
  redoStep,
  undoStep,
  type UndoEntry,
  type UndoStack,
} from '../utils/undoStack.js'

type Pasted = Record<number, PastedContent>

export type BufferEntry = UndoEntry<Pasted>

export type UseInputBufferProps = {
  /** Tope de pasos que se pueden deshacer. */
  maxBufferSize: number
  /** Pausa (ms) que cierra un grupo de edición. */
  debounceMs: number
}

export type UseInputBufferResult = {
  /**
   * Guarda el estado actual ANTES de cambiarlo. Con `nextText` (el texto
   * resultante) las pulsaciones seguidas se agrupan; sin él la edición es
   * discreta y abre un paso propio.
   */
  pushToBuffer: (
    text: string,
    cursorOffset: number,
    pastedContents?: Pasted,
    nextText?: string,
  ) => void
  /** Devuelve el estado anterior (o undefined si no hay nada que deshacer). */
  undo: (current: BufferEntry) => BufferEntry | undefined
  /** Devuelve el estado deshecho (o undefined si no hay nada que rehacer). */
  redo: (current: BufferEntry) => BufferEntry | undefined
  canUndo: boolean
  canRedo: boolean
  clearBuffer: () => void
}

/**
 * Historial de deshacer/rehacer del prompt. La pila vive en un ref (los manejadores
 * de teclas la leen siempre fresca, sin cierres obsoletos) y un contador de versión
 * fuerza el render cuando cambia canUndo/canRedo.
 */
export function useInputBuffer({
  maxBufferSize,
  debounceMs,
}: UseInputBufferProps): UseInputBufferResult {
  const stackRef = useRef<UndoStack<Pasted>>(emptyUndoStack<Pasted>())
  const [, setVersion] = useState(0)

  const commit = useCallback((next: UndoStack<Pasted>) => {
    const prev = stackRef.current
    stackRef.current = next
    if (
      stackCanUndo(prev) !== stackCanUndo(next) ||
      stackCanRedo(prev) !== stackCanRedo(next)
    ) {
      setVersion(v => v + 1)
    }
  }, [])

  const pushToBuffer = useCallback(
    (
      text: string,
      cursorOffset: number,
      pastedContents: Pasted = {},
      nextText?: string,
    ) => {
      commit(
        recordEdit(
          stackRef.current,
          { text, cursorOffset, pastedContents },
          nextText,
          Date.now(),
          { maxSteps: maxBufferSize, pauseMs: debounceMs },
        ),
      )
    },
    [commit, maxBufferSize, debounceMs],
  )

  const undo = useCallback(
    (current: BufferEntry): BufferEntry | undefined => {
      const r = undoStep(stackRef.current, current)
      commit(r.stack)
      return r.entry
    },
    [commit],
  )

  const redo = useCallback(
    (current: BufferEntry): BufferEntry | undefined => {
      const r = redoStep(stackRef.current, current)
      commit(r.stack)
      return r.entry
    },
    [commit],
  )

  const clearBuffer = useCallback(() => {
    commit(emptyUndoStack<Pasted>())
  }, [commit])

  const stack = stackRef.current
  return {
    pushToBuffer,
    undo,
    redo,
    canUndo: stackCanUndo(stack),
    canRedo: stackCanRedo(stack),
    clearBuffer,
  }
}

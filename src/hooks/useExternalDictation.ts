import * as React from 'react'
import { useEffect, useSyncExternalStore } from 'react'
import { externalDictation, type InterimRange } from '../utils/externalDictation.js'

type InsertTextHandle = {
  setInputWithCursor: (value: string, cursor: number) => void
  /** Envía `text` por el camino de Enter del prompt (cola, historial, comandos). */
  submit: (text: string) => void
  cursorOffset: number
}

/**
 * Conecta el prompt del REPL con el canal de dictado externo (socket UDS,
 * utils/externalDictation.ts). Devuelve el tramo provisional (tenue) para que
 * PromptInput lo pinte igual que el dictado nativo. No depende de /voice ni de
 * la API de Anthropic.
 *
 * Escribe por el mismo camino que el dictado nativo: `insertTextRef` (fija texto
 * y cursor a la vez) y, si el prompt aún no está montado, `setInputValueRaw`
 * actualizando antes `inputValueRef` para que la guarda de edición manual vea el
 * valor nuevo sin esperar al render.
 */
export function useExternalDictation({
  setInputValueRaw,
  inputValueRef,
  insertTextRef,
  isIdle,
  inputValue,
}: {
  setInputValueRaw: React.Dispatch<React.SetStateAction<string>>
  inputValueRef: React.MutableRefObject<string>
  insertTextRef: React.RefObject<InsertTextHandle | null>
  isIdle: () => boolean
  /** Valor actual del prompt; solo sirve para re-evaluar el conflicto tras cada cambio. */
  inputValue: string
}): InterimRange | null {
  const isIdleRef = React.useRef(isIdle)
  isIdleRef.current = isIdle

  useEffect(() => {
    externalDictation.registerHost({
      getInput: () => inputValueRef.current,
      getCursor: () => insertTextRef.current?.cursorOffset ?? inputValueRef.current.length,
      setInputWithCursor: (value, cursor) => {
        if (insertTextRef.current) {
          insertTextRef.current.setInputWithCursor(value, cursor)
        } else {
          inputValueRef.current = value
          setInputValueRaw(value)
        }
      },
      isIdle: () => isIdleRef.current(),
      submit: text => {
        insertTextRef.current?.submit(text)
      },
    })
    return () => externalDictation.registerHost(null)
  }, [setInputValueRaw, inputValueRef, insertTextRef])

  // Si la persona teclea o envía mientras hay dictado, el tramo tenue debe
  // desaparecer ya, no en la siguiente petición. Se compara con el ref (que se
  // actualiza de forma síncrona al escribir) y no con `inputValue`, que puede
  // ir un render por detrás de la última escritura del dictado.
  useEffect(() => {
    if (externalDictation.isActive()) externalDictation.syncInput()
  }, [inputValue])

  return useSyncExternalStore(externalDictation.subscribe, externalDictation.getInterimRange)
}

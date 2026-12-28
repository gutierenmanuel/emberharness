import type { RenderableMessage } from '../types/message.js'
import { INTERRUPT_MESSAGE, INTERRUPT_MESSAGE_FOR_TOOL_USE } from '../utils/messages.js'

/** Ancho de la columna de la hora: «HH:MM:SS» y un espacio. */
export const TIME_GUTTER_WIDTH = 9
/** Por debajo de este ancho de terminal la columna no se pinta. */
export const TIME_GUTTER_MIN_COLUMNS = 60

/** Salidas de comandos locales y avisos: cuelgan del mensaje anterior, que ya lleva su hora. */
const OUTPUT_PREFIXES = ['<bash-stdout', '<bash-stderr', '<local-command-stdout', '<local-command-stderr']

function isSpokenText(text: string): boolean {
  return (
    text !== INTERRUPT_MESSAGE &&
    text !== INTERRUPT_MESSAGE_FOR_TOOL_USE &&
    !OUTPUT_PREFIXES.some(p => text.startsWith(p))
  )
}

function hasOwnTime(msg: RenderableMessage, isUserContinuation: boolean): boolean {
  switch (msg.type) {
    case 'grouped_tool_use':
    case 'collapsed_read_search':
      return true
    case 'assistant': {
      const type = msg.message.content[0]?.type
      return !msg.isApiErrorMessage && (type === 'text' || type === 'tool_use')
    }
    case 'user': {
      const block = msg.message.content[0]
      if (typeof block !== 'object') return false
      // Una imagen tras el texto cuelga de él; sola, es el mensaje.
      if (block.type === 'image') return !isUserContinuation
      return block.type === 'text' && isSpokenText(block.text)
    }
    // Lo que la persona envía mientras el modelo trabaja.
    case 'attachment':
      return (
        msg.attachment.type === 'queued_command' &&
        msg.attachment.commandMode !== 'task-notification' &&
        !msg.attachment.isMeta
      )
    default:
      return false
  }
}

/** Hora local «HH:MM:SS» de lo que dice la persona, lo que responde el modelo y cada herramienta; null en el resto. */
export function messageTime(msg: RenderableMessage, isUserContinuation = false): string | null {
  if (!hasOwnTime(msg, isUserContinuation)) return null
  const queuedAt =
    msg.type === 'attachment' && msg.attachment.type === 'queued_command' ? msg.attachment.queuedAt : undefined
  const date = new Date(queuedAt ?? (msg as { timestamp?: string }).timestamp ?? NaN)
  if (Number.isNaN(date.getTime())) return null
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
}

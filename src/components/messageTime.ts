import type { CollapsedReadSearchGroup, NormalizedAssistantMessage, NormalizedMessage, RenderableMessage } from '../types/message.js'
import { INTERRUPT_MESSAGE, INTERRUPT_MESSAGE_FOR_TOOL_USE } from '../utils/messages.js'

/** Ancho de la columna de la hora: «HH:MM:SS» y un espacio. */
export const TIME_GUTTER_WIDTH = 9
/**
 * Sangría de más para el aviso «run in background», que ya trae 5: comparte línea con el contador en marcha
 * y así empieza donde acaba la columna.
 */
export const RUNNING_HINT_INDENT = TIME_GUTTER_WIDTH - 5
/** Por debajo de este ancho de terminal la columna no se pinta. */
export const TIME_GUTTER_MIN_COLUMNS = 60

/** Salidas de comandos locales y avisos: cuelgan del mensaje anterior, que ya lleva su hora. */
export const OUTPUT_PREFIXES = ['<bash-stdout', '<bash-stderr', '<local-command-stdout', '<local-command-stderr']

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

/** Cuándo se envió: la hora en que entró en la cola si tuvo que esperar; si no, la del mensaje. */
export function sentAt(msg: RenderableMessage | NormalizedMessage): Date | null {
  const queuedAt =
    msg.type === 'attachment' && msg.attachment.type === 'queued_command'
      ? msg.attachment.queuedAt
      : msg.type === 'user'
        ? msg.queuedAt
        : undefined
  const date = new Date(queuedAt ?? (msg as { timestamp?: string }).timestamp ?? NaN)
  return Number.isNaN(date.getTime()) ? null : date
}

function messageDate(msg: RenderableMessage, isUserContinuation = false): Date | null {
  return hasOwnTime(msg, isUserContinuation) ? sentAt(msg) : null
}

/** Hora local «HH:MM:SS» de lo que dice la persona, lo que responde el modelo y cada herramienta; null en el resto. */
export function messageTime(msg: RenderableMessage, isUserContinuation = false): string | null {
  const date = messageDate(msg, isUserContinuation)
  if (!date) return null
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')
}

/** Herramientas de un grupo plegado, en orden. */
export function groupToolUses(group: CollapsedReadSearchGroup): NormalizedAssistantMessage[] {
  return group.messages.flatMap((m: RenderableMessage) =>
    m.type === 'assistant' ? [m] : m.type === 'grouped_tool_use' ? m.messages : [],
  )
}

export type TimeDelta = { text: string; slow: boolean }

/** A partir de aquí el tiempo se resalta: es donde más se tarda. */
const SLOW_SECONDS = 30

/** «+12s», «+4m03s», «+1h02m» o «+2d05h» (7 celdas como mucho hasta 99 días); null por debajo de un segundo. */
export function formatDelta(seconds: number, sign = '+'): string | null {
  if (!(seconds >= 1)) return null
  const two = (n: number) => String(n).padStart(2, '0')
  if (seconds < 60) return `${sign}${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${sign}${minutes}m${two(seconds % 60)}s`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${sign}${hours}h${two(minutes % 60)}m`
  return `${sign}${Math.floor(hours / 24)}d${two(hours % 24)}h`
}

/**
 * Tiempo entre dos horas del historial. Resta segundos enteros para que cuadre con las horas que se ven.
 * Lo que tarda en escribir la persona no se resalta. Si la hora va hacia atrás (un mensaje enviado mientras
 * corría la herramienta de encima) no hay delta.
 */
export function deltaBetween(prev: Date | null, msg: RenderableMessage, isUserContinuation = false): TimeDelta | null {
  const date = messageDate(msg, isUserContinuation)
  const delta = prev && date && deltaBetweenDates(prev, date)
  const isPerson = msg.type === 'user' || msg.type === 'attachment'
  return delta ? { ...delta, slow: delta.slow && !isPerson } : null
}

export function deltaBetweenDates(prev: Date, date: Date): TimeDelta | null {
  const seconds = Math.floor(date.getTime() / 1000) - Math.floor(prev.getTime() / 1000)
  const text = formatDelta(seconds)
  return text ? { text, slow: seconds >= SLOW_SECONDS } : null
}

function isContinuation(messages: RenderableMessage[], i: number): boolean {
  return messages[i]?.type === 'user' && messages[i - 1]?.type === 'user'
}

/** Última hora que se ve en el historial antes del mensaje `end`. */
export function lastVisibleTime(
  messages: RenderableMessage[],
  end: number,
  isExpanded: (msg: RenderableMessage) => boolean,
): Date | null {
  for (let i = end - 1; i >= 0; i--) {
    const msg = messages[i]!
    // Un grupo desplegado enseña la hora de cada herramienta: la de encima es la última.
    const last = msg.type === 'collapsed_read_search' && isExpanded(msg) ? groupToolUses(msg).at(-1) : undefined
    const date = messageDate(last ?? msg, isContinuation(messages, i))
    if (date) return date
  }
  return null
}

/** Tiempo desde la hora anterior del historial hasta la del mensaje `index`. */
export function deltaFromPrevious(
  messages: RenderableMessage[],
  index: number,
  isExpanded: (msg: RenderableMessage) => boolean,
): TimeDelta | null {
  const msg = messages[index]
  const continues = isContinuation(messages, index)
  if (!msg || !messageDate(msg, continues)) return null
  return deltaBetween(lastVisibleTime(messages, index, isExpanded), msg, continues)
}

/** Tiempo entre dos herramientas seguidas de un grupo desplegado. */
export function deltaInGroup(
  prev: NormalizedAssistantMessage | undefined,
  msg: NormalizedAssistantMessage,
): TimeDelta | null {
  return prev ? deltaBetween(messageDate(prev), msg) : null
}

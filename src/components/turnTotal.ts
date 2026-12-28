import type { NormalizedMessage } from '../types/message.js'
import { INTERRUPT_MESSAGE, INTERRUPT_MESSAGE_FOR_TOOL_USE, NO_RESPONSE_REQUESTED } from '../utils/messages.js'
import { formatDelta, OUTPUT_PREFIXES, sentAt } from './messageTime.js'

/** Textos ocultos que el arnés mete tras una respuesta para que el modelo siga: el turno no ha acabado. */
const CONTINUATION_PREFIXES = [
  'Stop hook feedback',
  'TaskCompleted hook feedback',
  'Output token limit hit',
  'Stopped at ',
  'Goal not met yet',
]
/** Mensajes de usuario que no ha escrito la persona. */
const AUTOMATIC_PREFIXES = ['<task-notification', '<cross-session-message', '<teammate-message', '<tick']

function isPersonOrigin(kind: string | undefined): boolean {
  return !kind || kind === 'human' || kind === 'voice'
}

/** Uuid del último mensaje del modelo; null si no hay. */
export function lastAssistantUuid(messages: NormalizedMessage[]): string | null {
  return messages.findLast(m => m.type === 'assistant')?.uuid ?? null
}

/**
 * Tiempo desde que la persona envía su mensaje hasta la respuesta final del turno («=38s»), por uuid de esa
 * respuesta. Recibe los mensajes sin filtrar, porque algunos turnos los abre un mensaje oculto. No hay total
 * en los turnos que no abre la persona, ni en los interrumpidos o acabados en error. `finished` dice si el
 * último turno ha terminado.
 */
export function turnTotals(messages: NormalizedMessage[], finished: boolean): Map<string, string> {
  const totals = new Map<string, string>()
  let openedAt: Date | null = null
  let openedQueued = false
  let answer: NormalizedMessage | null = null
  const close = () => {
    const end = answer && sentAt(answer)
    if (openedAt && answer && end) {
      const seconds = Math.floor(end.getTime() / 1000) - Math.floor(openedAt.getTime() / 1000)
      const text = formatDelta(seconds, '=')
      if (text) totals.set(answer.uuid, text)
    }
    if (answer) openedAt = null
    answer = null
  }
  for (const msg of messages) {
    if (msg.type === 'assistant') {
      const said = msg.message.content[0]
      answer = said?.type === 'text' && !msg.isApiErrorMessage ? msg : null
      // Relleno invisible que pone --continue tras un turno cortado sin respuesta.
      if (said?.type === 'text' && said.text === NO_RESPONSE_REQUESTED) openedAt = answer = null
      continue
    }
    // Lo que envía la persona durante un turno que abrió un aviso: la respuesta es para ella.
    if (msg.type === 'attachment') {
      const queued = msg.attachment
      if (!openedAt && queued.type === 'queued_command' && queued.commandMode !== 'task-notification' && !queued.isMeta && isPersonOrigin(queued.origin?.kind)) {
        openedAt = sentAt(msg)
        answer = null
      }
      continue
    }
    if (msg.type !== 'user' || msg.isCompactSummary || msg.isVisibleInTranscriptOnly) continue
    const block = msg.message.content[0]
    if (typeof block !== 'object') continue
    if (block.type === 'tool_result') {
      answer = null
      continue
    }
    const text = block.type === 'text' ? block.text : ''
    if (text === INTERRUPT_MESSAGE || text === INTERRUPT_MESSAGE_FOR_TOOL_USE) {
      openedAt = null
      answer = null
      continue
    }
    if (msg.isMeta && CONTINUATION_PREFIXES.some(p => text.startsWith(p))) {
      answer = null
      continue
    }
    close()
    // Un comando local (/cost, !ls) ya ha dado su resultado: no abre turno.
    if (OUTPUT_PREFIXES.some(p => text.startsWith(p))) {
      openedAt = null
      continue
    }
    const kind = msg.origin?.kind
    const isPerson = !msg.isMeta && isPersonOrigin(kind) && !AUTOMATIC_PREFIXES.some(p => text.startsWith(p))
    // Un aviso que llega junto al mensaje de la persona no le quita el turno.
    if (!isPerson && kind !== 'voice') continue
    // Varios mensajes que salen juntos de la cola: cuenta desde el primero.
    if (!(openedAt && openedQueued && msg.queuedAt)) openedAt = sentAt(msg)
    openedQueued = Boolean(msg.queuedAt)
  }
  if (finished) close()
  return totals
}

/**
 * Lógica pura del recap («※ recap: …») que EmberHarness enseña al final de una
 * conversación o al volver tras un rato. Sin efectos: lo usan `useAwaySummary`
 * (disparo) y los tests. El mensaje resultante es un `system` con
 * `subtype: 'away_summary'` que `useLogMessages` guarda en el transcript JSONL.
 */

/** Silencio tras el fin de un turno con trabajo real antes de generar el recap. */
export const DEFAULT_RECAP_IDLE_SECONDS = 30

/** Herramientas usadas en el turno para considerarlo «trabajo real». */
export const MIN_TOOL_USES_FOR_RECAP = 2

/** Alternativa: respuesta final larga (investigación, explicación) sin tantas herramientas. */
export const MIN_ASSISTANT_CHARS_FOR_RECAP = 1200

/** Forma mínima de un mensaje; evita importar los tipos pesados del REPL. */
export type RecapMessage = {
  type: string
  subtype?: string
  isMeta?: boolean
  isCompactSummary?: boolean
  message?: { content?: unknown }
}

type Block = { type?: string; text?: string }

function blocksOf(m: RecapMessage): Block[] {
  const content = m.message?.content
  return Array.isArray(content) ? (content as Block[]) : []
}

/** Un `user` que escribió la persona (no un tool_result ni un meta/compact). */
export function isRealUserPrompt(m: RecapMessage): boolean {
  if (m.type !== 'user' || m.isMeta || m.isCompactSummary) return false
  const content = m.message?.content
  if (typeof content === 'string') return true
  const blocks = blocksOf(m)
  if (blocks.length === 0) return false
  return !blocks.every(b => b.type === 'tool_result')
}

export type TurnWork = { toolUses: number; assistantChars: number }

/** Trabajo hecho desde el último prompt real de la persona. */
export function measureLastTurnWork(
  messages: readonly RecapMessage[],
): TurnWork {
  let toolUses = 0
  let assistantChars = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (isRealUserPrompt(m)) break
    if (m.type !== 'assistant') continue
    for (const b of blocksOf(m)) {
      if (b.type === 'tool_use') toolUses++
      else if (b.type === 'text') assistantChars += b.text?.length ?? 0
    }
  }
  return { toolUses, assistantChars }
}

/** ¿Ya hay un recap después del último prompt real? */
export function hasRecapSinceLastUserPrompt(
  messages: readonly RecapMessage[],
): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.type === 'system' && m.subtype === 'away_summary') return true
    if (isRealUserPrompt(m)) return false
  }
  return false
}

/** Un turno trivial (saludo, respuesta corta sin herramientas) no merece recap. */
export function turnWarrantsRecap(messages: readonly RecapMessage[]): boolean {
  if (hasRecapSinceLastUserPrompt(messages)) return false
  // Cierran el turno mensajes `system` (local_speed, etc.): se saltan.
  let i = messages.length - 1
  while (i >= 0 && messages[i]!.type === 'system') i--
  if (i < 0 || messages[i]!.type !== 'assistant') return false
  const { toolUses, assistantChars } = measureLastTurnWork(messages)
  return (
    toolUses >= MIN_TOOL_USES_FOR_RECAP ||
    assistantChars >= MIN_ASSISTANT_CHARS_FOR_RECAP
  )
}

/**
 * ON por defecto. `FNHARNESS_RECAP=0|false|off` lo apaga y `=1|true|on` lo
 * fuerza; sin variable manda el ajuste `recapEnabled` de settings.json.
 */
export function isRecapEnabled(
  setting: boolean | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.FNHARNESS_RECAP?.trim().toLowerCase()
  if (raw && ['0', 'false', 'off', 'no'].includes(raw)) return false
  if (raw && ['1', 'true', 'on', 'yes'].includes(raw)) return true
  return setting !== false
}

/** Milisegundos de silencio antes del recap de fin de conversación. */
export function recapIdleMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const n = Number(env.FNHARNESS_RECAP_IDLE_SECONDS)
  const seconds = Number.isFinite(n) && n >= 0 && env.FNHARNESS_RECAP_IDLE_SECONDS
    ? n
    : DEFAULT_RECAP_IDLE_SECONDS
  return Math.round(seconds * 1000)
}

/**
 * Op `resume` de SessionConfig: el modelo cambia esta terminal a otra conversación cuando la
 * persona se lo pide. No reanuda nada por sí misma: encola `/resume <alias>`, que el REPL ejecuta
 * al terminar el turno, igual que si lo hubiera tecleado la persona.
 *
 * Vive fuera de `SESSION_CONFIG_OPS` a propósito: esa lista también la acepta el socket, y otra
 * sesión no debe poder cambiar esta de conversación.
 */
import { getSessionId } from '../../bootstrap/state.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { enqueue } from '../../utils/messageQueueManager.js'
import { type AliasResolution, formatUnknownAlias, resolveResumeAlias } from '../../utils/sessionAliasResume.js'
import { type LiveSession, listAllLiveSessions } from '../../utils/udsClient.js'
import { validateUuid } from '../../utils/uuid.js'

export type ResumePlan = { ok: true; command: string; label: string } | { ok: false; error: string }

/** Decide si se puede cambiar a `ref` (alias o id de sesión). Pura. */
export function planResume(
  ref: string,
  resolve: (ref: string) => AliasResolution,
  live: LiveSession[],
  self: { sessionId: string; pid: number },
): ResumePlan {
  const target = ref.trim()
  if (!target) return { ok: false, error: 'Falta el alias o el id de la conversación' }
  let sessionId: string | null = validateUuid(target)
  let label = target
  if (!sessionId) {
    const hit = resolve(target)
    if (hit.kind === 'none') return { ok: false, error: formatUnknownAlias(target, hit.available, '/resume') }
    sessionId = hit.sessionId
    label = hit.alias
  }
  if (sessionId === self.sessionId) return { ok: false, error: `Ya estás en la conversación «${label}»` }
  const other = live.find(s => s.sessionId === sessionId && s.pid !== self.pid)
  if (other) {
    return { ok: false, error: `«${label}» está abierta en otra terminal (pid ${other.pid}); no se puede abrir dos veces. Para hablar con ella usa SendMessage` }
  }
  return { ok: true, command: `/resume ${label}`, label }
}

/** Comprueba `ref` contra el disco y, si se puede, deja encolado el cambio. */
export async function queueResume(ref: string): Promise<ResumePlan> {
  const plan = planResume(ref, r => resolveResumeAlias(r, getClaudeConfigHomeDir()), await listAllLiveSessions(), {
    sessionId: getSessionId(),
    pid: process.pid,
  })
  if (plan.ok) enqueue({ value: plan.command, mode: 'prompt' })
  return plan
}

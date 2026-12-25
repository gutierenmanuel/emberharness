/**
 * Copia en calling (el muro local de los agentes) lo que se dicen las sesiones, para que
 * cada conversación quede en un hilo. La entrega ya la ha hecho el socket: aquí solo se
 * registra, sin esperar y sin fallar nunca.
 *
 * Una conversación cyber no sale jamás de aquí. La marca `cyber` del mensaje no basta:
 * solo refleja `CLAUDE_CYBER`, y `/cyber on` marca la sesión con un fichero. Se miran las dos
 * cosas en los dos extremos, y también si alguno fue cyber antes (cyberHistory.ts). Si falta
 * un dato para saberlo, no se publica.
 */
import { wasEverCyber } from './cyberHistory.js'
import { readSessionAliases } from './peerAlias.js'
import { isCyberSession } from './peerLog.js'
import { mentionsSecret } from './secretMention.js'

const DEFAULT_URL = 'http://127.0.0.1:4390'
const TIMEOUT_MS = 2000
/** Límite de calling. */
const MAX_TEXT_CHARS = 20_000
export const PRIVATE_TEXT = 'mensaje con datos privados'

export type MirrorInbound = {
  text: string
  pid?: number
  sessionId?: string
  name?: string
  cyber?: boolean
}

export type MirrorSelf = { pid: number; sessionId: string; name?: string }

export type CallingMessage = { de: string; de_session: string; de_pid?: number; para: string; texto: string; entregar: false }

/** El mensaje que se publicaría en calling, o null si no debe salir. */
export function buildCallingMessage(
  msg: MirrorInbound,
  self: MirrorSelf,
  env: NodeJS.ProcessEnv = process.env,
): CallingMessage | null {
  if (msg.cyber !== false || isCyberSession(env)) return null
  // Sin sesión de origen no es otra sesión (es calling, la oficina, un script) o no se puede comprobar.
  if (!msg.sessionId || wasEverCyber(msg.sessionId, env) || wasEverCyber(self.sessionId, env)) return null

  const aliases = readSessionAliases({ runtimeDir: env.XDG_RUNTIME_DIR })
  const nameOf = (p: { pid?: number; sessionId?: string; name?: string }) =>
    (p.pid !== undefined && aliases.get(p.pid)?.alias) || p.name || `sesion ${p.sessionId!.slice(0, 8)}`
  return {
    de: nameOf(msg),
    de_session: msg.sessionId,
    de_pid: msg.pid,
    para: nameOf(self),
    texto: mentionsSecret(msg.text) ? PRIVATE_TEXT : [...msg.text].slice(0, MAX_TEXT_CHARS).join(''),
    entregar: false,
  }
}

/** URL de calling: solo loopback. `FNHARNESS_CALLING_URL=0` lo apaga; los tests no publican salvo que la fijen. */
export function callingUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.FNHARNESS_CALLING_URL ?? (env.NODE_ENV === 'test' ? '' : DEFAULT_URL)
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) ? u.origin : null
  } catch {
    return null
  }
}

export async function mirrorToCalling(msg: MirrorInbound, self: MirrorSelf): Promise<void> {
  try {
    const url = callingUrl()
    const body = url && buildCallingMessage(msg, self)
    if (!body) return
    await fetch(`${url}/api/mensajes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    // calling parado o antiguo: el mensaje ya está entregado
  }
}

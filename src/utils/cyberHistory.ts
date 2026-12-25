/**
 * ¿Ha sido cyber esta sesión alguna vez? `/cyber off` quita la marca viva, pero lo hablado
 * sigue en la conversación, así que hace falta un registro que no se borre: un fichero
 * vacío por sesión en `${XDG_STATE_HOME:-~/.local/state}/fnharness-cyber-ever/`. Lo escriben
 * cyber_session_state.py (`/cyber on|off`, venga de donde venga) y este módulo.
 */
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { isCyberSession } from './peerLog.js'

const VALID_ID = /^[\w-]+$/

function everDir(env: NodeJS.ProcessEnv): string {
  return join(env.XDG_STATE_HOME || join(env.HOME || homedir(), '.local', 'state'), 'fnharness-cyber-ever')
}

/** Apunta la sesión para siempre. Nunca lanza. */
export function rememberCyber(sessionId: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!VALID_ID.test(sessionId)) return
  try {
    mkdirSync(everDir(env), { recursive: true, mode: 0o700 })
    writeFileSync(join(everDir(env), sessionId), '')
  } catch {
    // sin disco no hay registro; la marca viva sigue valiendo
  }
}

/** La sesión es cyber ahora (marca de `/cyber on`) o lo fue. Un id raro cuenta como cyber. */
export function wasEverCyber(sessionId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!VALID_ID.test(sessionId)) return true
  if (existsSync(join(everDir(env), sessionId))) return true
  const run = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`
  if (!existsSync(join(run, 'fnharness-cyber-sessions', sessionId))) return false
  rememberCyber(sessionId, env)
  return true
}

/** Una copia (`/branch`, `--fork-session`) lleva la conversación de su origen, y con ella su pasado cyber. */
export function inheritCyber(from: string | undefined, to: string, env: NodeJS.ProcessEnv = process.env): void {
  if (from && wasEverCyber(from, env)) rememberCyber(to, env)
}

/** Para los procesos con CLAUDE_CYBER: apunta la sesión actual, que se puede reanudar luego sin la variable. */
export function rememberIfCyberProcess(sessionId: string): void {
  if (isCyberSession()) rememberCyber(sessionId)
}

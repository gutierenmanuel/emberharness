/**
 * ¿Ha sido cyber esta sesión alguna vez? `/cyber off` quita la marca viva, pero lo hablado
 * sigue en la conversación, así que hace falta un registro que no se borre: un fichero
 * vacío por sesión en `${XDG_STATE_HOME:-~/.local/state}/fnharness-cyber-ever/`. Lo escriben
 * cyber_session_state.py (`/cyber on|off`, venga de donde venga) y este módulo.
 *
 * Ante la duda, cyber: solo cuenta como «no» lo que se puede comprobar. `.listo` lo crea
 * `cyber_session_state.py init` al instalar; si falta, el registro se ha perdido o nunca lo hubo.
 */
import { lstatSync, mkdirSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { isCyberSession } from './peerLog.js'

const VALID_ID = /^[\w-]+$/

function everDir(env: NodeJS.ProcessEnv): string {
  return join(env.XDG_STATE_HOME || join(env.HOME || homedir(), '.local', 'state'), 'fnharness-cyber-ever')
}

/** false solo si se comprueba que no existe; ilegible, roto o sin permiso cuenta como que sí. */
function mayExist(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

function registryReady(env: NodeJS.ProcessEnv): boolean {
  try {
    return lstatSync(join(everDir(env), '.listo')).isFile()
  } catch {
    return false
  }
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

/** La sesión es cyber ahora (marca de `/cyber on`), lo fue o no se puede saber. */
export function wasEverCyber(sessionId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!VALID_ID.test(sessionId) || !registryReady(env)) return true
  if (mayExist(join(everDir(env), sessionId))) return true
  const run = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`
  if (!mayExist(join(run, 'fnharness-cyber-sessions', sessionId))) return false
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

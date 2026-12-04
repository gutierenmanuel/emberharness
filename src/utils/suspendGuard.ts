/**
 * La terminal no puede suspender la sesión.
 *
 * Con la TTY en modo crudo (ISIG apagado, lo normal mientras la TUI lee teclas) Ctrl+Z
 * llega como el byte \x1a y es una tecla más (deshacer en el prompt). Pero en cualquier
 * momento con ISIG encendido (arranque, un diálogo que no pide modo crudo, un subproceso
 * que lo restaura) el núcleo mandaría SIGTSTP y pararía el proceso, cortando los
 * subagentes en segundo plano. Un manejador de SIGTSTP sustituye la acción por defecto
 * (parar) por no hacer nada.
 *
 * Se instala UNA vez y nunca se retira: en Bun, quitar un listener de señal puede
 * restaurar la acción por defecto del núcleo (ver gracefulShutdown.ts).
 * Suspender de verdad es una acción explícita: ctrl+x ctrl+z (chat:suspend).
 */

type SignalTarget = Pick<NodeJS.Process, 'on' | 'listenerCount'>

let installed = false

export function installSuspendGuard(
  proc: SignalTarget = process,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === 'win32') return false
  if (installed && proc === process) return false
  proc.on('SIGTSTP', () => {
    // intencionadamente vacío: Ctrl+Z en la terminal no para la sesión
  })
  if (proc === process) installed = true
  return true
}

/** Solo para tests: permite reinstalar sobre el proceso real. */
export function resetSuspendGuardForTests(): void {
  installed = false
}

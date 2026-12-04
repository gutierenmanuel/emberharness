// Sonda para ctrlZ.e2e.test.ts: un proceso en una TTY en modo cocinado (ISIG encendido) que
// opcionalmente instala el guardián de SIGTSTP y se queda vivo.
import { installSuspendGuard } from '../../../src/utils/suspendGuard.js'

if (process.env.PROBE_GUARD === '1') installSuspendGuard()
console.log('PROBE_READY')
setInterval(() => {}, 1000)

/**
 * Comandos Bash que corren ahora mismo en todas las sesiones de la máquina. Se leen de /proc, así que las demás
 * sesiones no tienen que hacer nada, tampoco las abiertas con una versión anterior. Lo usa /procesos. Solo Linux.
 */
import { readFile } from 'fs/promises'
import {
  childrenOf,
  type CommandNow,
  describeNow,
  LABEL_ENV,
  type ProcSample,
  safeCommand,
  sampleTree,
  type TreeSample,
} from './commandMetrics.js'
import { readSessionAliases } from './peerAlias.js'
import { readRegistryEntries } from './sessionDirectory/registryReader.js'

export type LiveSession = { pid: number; name: string }

export type LiveCommand = {
  pid: number
  session: string
  /** Lo que el agente dijo que hace; vacío si su versión de emberh aún no lo apunta. */
  description: string
  command: string
  elapsedMs: number
  /** Parte de un núcleo que gasta desde la foto anterior; en la primera, la media desde que arrancó. */
  cpuShare: number
  memBytes: number
  now: CommandNow
  procs: ProcSample[]
}

export type LiveSnapshot = { sessions: number; commands: LiveCommand[]; samples: Map<number, TreeSample> }

/** El comando que pidió el agente, sacado de la orden que emberh pasa al shell (bashProvider.ts). Null si no es una. */
export function commandFromShellArgs(args: string[]): string | null {
  const quoted = /(?:^| && )eval ([\s\S]*) && pwd -P >\| \S+$/.exec(args.at(-1) ?? '')?.[1]?.replace(/ \\?< \/dev\/null/, '')
  if (quoted === undefined) return null
  if (/^"[\s\S]*"$/.test(quoted)) return quoted.slice(1, -1).replace(/\\(["\\$`!])/g, '$1')
  return quoted.replace(/^'([\s\S]*)'$/, '$1').replace(/'"'"'|'\\''/g, "'")
}

async function liveSessions(): Promise<LiveSession[]> {
  const aliases = readSessionAliases()
  return (await readRegistryEntries()).map(({ record }) => {
    const alias = aliases.get(record.pid)
    return { pid: record.pid, name: alias ? `${alias.emoji} ${alias.alias}`.trim() : `sesión ${record.pid}` }
  })
}

const read = (path: string) => readFile(path, 'utf8').catch(() => '')

/** Milisegundos desde que arrancó un proceso, según su `stat` y el reloj del sistema. */
function elapsedOf(stat: string, uptimeMs: number): number {
  const startTicks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
  return Math.max(0, uptimeMs - startTicks * 10)
}

/** Foto de los comandos en marcha, del más antiguo al más reciente. Con la anterior sabe quién gasta CPU ahora. */
export async function readLiveCommands(previous?: LiveSnapshot, sessions?: LiveSession[]): Promise<LiveSnapshot> {
  const all = sessions ?? (await liveSessions())
  const uptimeMs = Number((await read('/proc/uptime')).split(' ')[0]) * 1000
  const samples = new Map<number, TreeSample>()

  const readCommand = async (pid: number, session: string): Promise<LiveCommand | null> => {
    const command = commandFromShellArgs((await read(`/proc/${pid}/cmdline`)).split('\0').filter(Boolean))
    if (command === null) return null
    const [sample, environ, stat] = await Promise.all([
      sampleTree(pid),
      read(`/proc/${pid}/environ`),
      read(`/proc/${pid}/stat`),
    ])
    const before = previous?.samples.get(pid)
    const now = describeNow(sample, before)
    if (!now || !stat) return null // terminó mientras se leía
    samples.set(pid, sample)
    const elapsedMs = elapsedOf(stat, uptimeMs)
    const [spentMs, overMs] = before ? [sample.cpuMs - before.cpuMs, sample.at - before.at] : [sample.cpuMs, elapsedMs]
    return {
      pid,
      session,
      description: environ.split('\0').find(e => e.startsWith(`${LABEL_ENV}=`))?.slice(LABEL_ENV.length + 1) ?? '',
      command: safeCommand(command),
      elapsedMs,
      cpuShare: Math.max(0, spentMs / Math.max(1, overMs)),
      memBytes: sample.rss,
      now,
      procs: sample.procs,
    }
  }

  const perSession = await Promise.all(
    all.map(async ({ pid, name }) => Promise.all((await childrenOf(pid)).map(child => readCommand(child, name)))),
  )
  const commands = perSession
    .flat()
    .filter(c => c !== null)
    .sort((a, b) => b.elapsedMs - a.elapsedMs)
  return { sessions: all.length, commands, samples }
}

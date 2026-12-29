/**
 * Mide en qué gasta su tiempo cada comando Bash: tramos (cola, hooks, permiso, ejecución), CPU, memoria, disco y,
 * si espera, a qué. El resultado se cuelga del mensaje del resultado (`commandMetrics`) y se añade como una línea a
 * `<config>/bash-metrics/AAAA-MM-DD.jsonl`. Formato: docs/bash_metrics.md. Solo Linux; FNHARNESS_BASH_METRICS=0 lo apaga.
 */
import type { ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { appendFile, mkdir, readdir, readFile, readlink } from 'fs/promises'
import { basename, join } from 'path'
import { getSessionId } from '../bootstrap/state.js'
import { redactSecrets } from '../services/teamMemorySync/secretScanner.js'
import { logForDebugging } from './debug.js'
import { getClaudeConfigHomeDir } from './envUtils.js'
import { errorMessage } from './errors.js'

export type WaitKind = 'red' | 'disco' | 'candado' | 'pausa' | 'teclado' | 'cpu' | 'otro'

export type CommandMetrics = {
  /** Desde que el modelo lo pidió hasta que su resultado estuvo listo. */
  totalMs: number
  queueMs: number
  preHooksMs: number
  permissionMs: number
  /** Desde que arranca el shell hasta que termina. */
  execMs: number
  /** Desde que termina el shell hasta que el resultado está listo: hooks de después incluidos. */
  afterMs: number
  exitCode: number | null
  signal: string | null
  /** Sin CPU ni disco exactos: el proceso seguía vivo o no se pudo recoger. */
  partial?: true
  cpuUserMs?: number
  cpuSysMs?: number
  /** Pico aproximado de memoria del comando y sus hijos. */
  memBytes?: number
  diskReadBytes?: number
  diskWriteBytes?: number
  /** Tiempo que la máquina entera pasó frenada por cada recurso mientras corría. */
  pressureMs?: { cpu: number; io: number; memory: number }
  /** Lo que más se vio hacer al comando en las muestras, y a qué proceso. */
  waitingOn?: WaitKind
  waitingProc?: string
  samples: number
  /** Procesos del comando que siguen vivos después de terminar el shell. */
  leftover?: number
}

/** Qué hace un comando en marcha: trabaja (`cpu`) o a qué espera, y el proceso que lo explica. */
export type CommandNow = { waitingOn: WaitKind; waitingProc: string; pid: number }

export type ProcSample = {
  pid: number
  parent: number
  name: string
  kind: WaitKind
  /** CPU suya y de los hijos que ya recogió. */
  cpuMs: number
  ownCpuMs: number
  rss: number
  leaf: boolean
}

/** Un programa de un comando en marcha; si tiene varios procesos, van sumados. */
export type LiveProgram = { name: string; count: number; kind: WaitKind; cpuShare: number; memBytes: number }

/** Lo que se enseña en vivo de un comando. `cpuShare` es la parte de un núcleo que gasta. */
export type CommandLive = { now: CommandNow; cpuShare: number; memBytes: number; programs: LiveProgram[] }

/** Foto de un comando con todos sus hijos. */
export type TreeSample = { at: number; rss: number; cpuMs: number; procs: ProcSample[] }

type Phase = 'preHooksMs' | 'permissionMs'

type Run = {
  startedAt: number
  endedAt?: number
  pid: number
  exitCode: number | null
  signal: string | null
  usage?: Pick<CommandMetrics, 'cpuUserMs' | 'cpuSysMs' | 'diskReadBytes' | 'diskWriteBytes'>
  memBytes: number
  pressureStart: Pressure | null
  pressureEnd?: Pressure | null
  seen: Map<string, number>
  samples: number
  last?: TreeSample
  live?: CommandLive
  exited: Promise<void>
  isBackgrounded: () => boolean
}

type Entry = { phases: Partial<Record<Phase, number>>; run?: Run }
type Pressure = { cpu: number; io: number; memory: number }

const entries = new Map<string, Entry>()

export function commandMetricsEnabled(): boolean {
  return process.platform === 'linux' && process.env.FNHARNESS_BASH_METRICS !== '0'
}

function entryFor(id: string): Entry {
  let entry = entries.get(id)
  if (!entry) entries.set(id, (entry = { phases: {} }))
  return entry
}

/** Apunta lo que duró un tramo anterior a la ejecución. */
export function noteCommandPhase(id: string, phase: Phase, ms: number): void {
  if (commandMetricsEnabled()) entryFor(id).phases[phase] = ms
}

// ---------------------------------------------------------------------------
// Lectura de /proc
// ---------------------------------------------------------------------------

/** Microsegundos acumulados de la línea «some» de /proc/pressure. */
export function parsePressure(text: string): number {
  return Number(/^some .*total=(\d+)/m.exec(text)?.[1] ?? 0)
}

function readPressure(): Pressure | null {
  try {
    const read = (name: string) => parsePressure(readFileSync(`/proc/pressure/${name}`, 'utf8'))
    return { cpu: read('cpu'), io: read('io'), memory: read('memory') }
  } catch {
    return null
  }
}

/** Pico de memoria de emberh: es lo que el kernel apunta a un hijo al arrancar, aunque ahora emberh use menos. */
function readPeakRss(): number {
  try {
    return Number(/^VmHWM:\s+(\d+)/m.exec(readFileSync('/proc/self/status', 'utf8'))![1]) * 1024
  } catch {
    return Infinity
  }
}

/** Campos de /proc/<pid>/stat; el nombre puede llevar espacios y paréntesis. */
export function parseStat(text: string): { name: string; state: string; session: number } {
  const close = text.lastIndexOf(')')
  const fields = text.slice(close + 2).split(' ')
  return { name: text.slice(text.indexOf('(') + 1, close), state: fields[0]!, session: Number(fields[3]) }
}

/** CPU de un proceso: la suya, y sumada a la de los hijos que ya recogió. El kernel la cuenta en centésimas. */
export function parseCpuMs(stat: string): { own: number; withChildren: number } {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const sum = (from: number, to: number) => fields.slice(from, to).reduce((total, t) => total + Number(t), 0) * 10
  return { own: sum(11, 13), withChildren: sum(11, 15) }
}

/** A qué espera un proceso según su estado y la función del kernel en la que está parado. */
export function classifyWait(state: string, wchan: string, stdin = ''): WaitKind {
  if (state === 'R') return 'cpu'
  if (state === 'D' || /^(io_|folio_|wait_on_page|jbd2|blk_|submit_bio)/.test(wchan)) return 'disco'
  if (/tty|wait_woken/.test(wchan) && /^\/dev\/(pts|tty)/.test(stdin)) return 'teclado'
  if (/lock|futex/.test(wchan)) return 'candado'
  if (/nanosleep/.test(wchan)) return 'pausa'
  if (/poll|select|sk_wait|wait_woken|inet_|tcp_|unix_stream|skb_/.test(wchan)) return 'red'
  return 'otro'
}

export async function childrenOf(pid: number): Promise<number[]> {
  const threads = await readdir(`/proc/${pid}/task`).catch(() => [])
  const lists = await Promise.all(threads.map(t => readFile(`/proc/${pid}/task/${t}/children`, 'utf8').catch(() => '')))
  return lists.flatMap(l => l.split(' ').filter(Boolean).map(Number))
}

/** Node llama «MainThread» a su proceso, que no dice nada: se usa el programa que ejecuta (`tsc`). */
async function nodeProgram(pid: number): Promise<string> {
  const [node = '', script = ''] = (await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')).split('\0')
  return basename(script && !script.startsWith('-') ? script : node) || 'node'
}

export async function sampleTree(root: number): Promise<TreeSample> {
  const sample: TreeSample = { at: Date.now(), rss: 0, cpuMs: 0, procs: [] }
  const visit = async (pid: number, parent: number): Promise<void> => {
    const [stat, status, wchan, stdin, children] = await Promise.all([
      readFile(`/proc/${pid}/stat`, 'utf8').catch(() => ''),
      readFile(`/proc/${pid}/status`, 'utf8').catch(() => ''),
      readFile(`/proc/${pid}/wchan`, 'utf8').catch(() => ''),
      readlink(`/proc/${pid}/fd/0`).catch(() => ''),
      childrenOf(pid),
    ])
    if (!stat) return
    const { name: comm, state } = parseStat(stat)
    const cpu = parseCpuMs(stat)
    const rss = Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0) * 1024
    sample.procs.push({
      pid,
      parent,
      name: comm === 'MainThread' ? await nodeProgram(pid) : comm,
      kind: classifyWait(state, wchan, stdin),
      cpuMs: cpu.withChildren,
      ownCpuMs: cpu.own,
      rss,
      leaf: children.length === 0,
    })
    sample.cpuMs += cpu.withChildren
    sample.rss += rss
    await Promise.all(children.map(child => visit(child, pid)))
  }
  await visit(root, 0)
  return sample
}

/** De un árbol de procesos, el que explica la espera: uno que trabaja, si no uno con causa conocida. */
export function mainLeaf<T extends { kind: WaitKind }>(leaves: T[]): T | undefined {
  return leaves.find(l => l.kind === 'cpu') ?? leaves.find(l => l.kind !== 'otro') ?? leaves[0]
}

/** Desde esta parte de un núcleo se dice que un comando trabaja. */
const WORKING_SHARE = 0.1

/**
 * Qué hace un comando ahora. Con una foto anterior manda la CPU gastada entre las dos: en un instante suelto, uno que
 * trabaja puede pillarse parado, y uno que espera, despierto.
 */
export function describeNow(sample: TreeSample, before?: TreeSample): CommandNow | undefined {
  const leaves = sample.procs.filter(p => p.leaf)
  let main = mainLeaf(leaves)
  if (before) {
    const spent = (p: ProcSample) => p.cpuMs - (before.procs.find(b => b.pid === p.pid)?.cpuMs ?? 0)
    if (sample.cpuMs - before.cpuMs >= WORKING_SHARE * (sample.at - before.at)) {
      const busiest = sample.procs.reduce((a, b) => (spent(b) > spent(a) ? b : a))
      return { waitingOn: 'cpu', waitingProc: busiest.name, pid: busiest.pid }
    }
    main = mainLeaf(leaves.filter(p => p.kind !== 'cpu')) ?? main
  }
  return main && { waitingOn: main.kind, waitingProc: main.name, pid: main.pid }
}

/** Los que solo lanzan a otro y esperan a que acabe: mientras tienen hijos no se enseñan. */
const LAUNCHERS = new Set(['zsh', 'bash', 'sh', 'dash', 'timeout'])

/** Los programas de un comando, en el orden en que arrancaron. */
function programsOf(sample: TreeSample, before: TreeSample | undefined, overMs: number): LiveProgram[] {
  const groups = new Map<string, ProcSample[]>()
  for (const p of [...sample.procs].sort((a, b) => a.pid - b.pid)) {
    if (!p.leaf && LAUNCHERS.has(p.name)) continue
    groups.set(p.name, [...(groups.get(p.name) ?? []), p])
  }
  return [...groups].map(([name, procs]) => {
    const earlier = (p: ProcSample) => before?.procs.find(b => b.pid === p.pid)?.ownCpuMs ?? 0
    const cpuShare = procs.reduce((total, p) => total + p.ownCpuMs - earlier(p), 0) / overMs
    // Uno parado que tiene hijos los espera a ellos, aunque el kernel lo vea atento a la red (Node, Bun).
    const waiting = mainLeaf(procs.filter(p => p.leaf && p.kind !== 'cpu'))?.kind ?? (procs.some(p => p.leaf) ? 'cpu' : 'otro')
    return {
      name,
      count: procs.length,
      kind: cpuShare >= WORKING_SHARE ? 'cpu' : waiting,
      cpuShare,
      memBytes: procs.reduce((total, p) => total + p.rss, 0),
    }
  })
}

/** Lo que se enseña de un comando que lleva `elapsedMs`. Sin foto anterior, la CPU es la media desde que arrancó. */
export function describeLive(
  sample: TreeSample,
  before: TreeSample | undefined,
  elapsedMs: number,
): CommandLive | undefined {
  const now = describeNow(sample, before)
  if (!now) return undefined
  const overMs = Math.max(1, before ? sample.at - before.at : elapsedMs)
  return {
    now,
    cpuShare: Math.max(0, sample.cpuMs - (before?.cpuMs ?? 0)) / overMs,
    memBytes: sample.rss,
    programs: programsOf(sample, before, overMs),
  }
}

async function countSession(session: number): Promise<number> {
  const pids = (await readdir('/proc').catch(() => [])).filter(name => /^\d+$/.test(name))
  const stats = await Promise.all(pids.map(pid => readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')))
  return stats.filter(s => {
    if (!s) return false
    const { session: sid, state } = parseStat(s)
    return sid === session && state !== 'Z'
  }).length
}

/**
 * Primeras muestras rápidas para los comandos cortos; luego una por segundo, que es lo que se enseña en vivo. En
 * segundo plano se espacian, porque pueden durar horas.
 */
function nextSampleDelay(run: Run): number {
  if (run.samples === 0) return 100
  if (run.samples === 1) return 300
  return run.isBackgrounded() ? Math.min(30_000, Math.max(1000, (Date.now() - run.startedAt) / 30)) : 1000
}

function startSampler(run: Run): void {
  const schedule = () => {
    setTimeout(async () => {
      if (run.endedAt) return
      const sample = await sampleTree(run.pid)
      if (run.endedAt) return
      run.memBytes = Math.max(run.memBytes, sample.rss)
      const leaf = mainLeaf(sample.procs.filter(p => p.leaf))
      if (leaf) {
        const key = `${leaf.kind} ${leaf.name}`
        run.seen.set(key, (run.seen.get(key) ?? 0) + 1)
      }
      run.live = describeLive(sample, run.last, sample.at - run.startedAt)
      run.last = sample
      run.samples++
      schedule()
    }, nextSampleDelay(run)).unref()
  }
  schedule()
}

// ---------------------------------------------------------------------------
// Lanzamiento
// ---------------------------------------------------------------------------

/** Lo que ShellCommand usa de un ChildProcess cuando la salida va a un fichero. */
class MeasuredChild extends EventEmitter {
  readonly stdout = null
  readonly stderr = null
  constructor(
    readonly pid: number,
    /** Se guarda para que la entrada del comando siga abierta mientras viva. */
    readonly stdin: unknown,
  ) {
    super()
  }
}

/** Variable con la que cada comando lleva encima su descripción, para que /procesos la lea desde otra sesión. */
export const LABEL_ENV = 'EMBERH_BASH_LABEL'

/**
 * Como `spawn` con la salida a un fichero, pero con Bun.spawn: es la única forma de que el kernel entregue el gasto
 * exacto (wait4) del shell y de los hijos que recogió. Lanza si el binario no arranca.
 */
export function spawnMeasured(
  id: string,
  binary: string,
  args: string[],
  options: {
    env: Record<string, string | undefined>
    cwd: string
    outputFd: number
    detached: boolean
    label?: string
  },
): ChildProcess {
  const parentPeak = readPeakRss()
  const pressureStart = readPressure()
  let markExited!: () => void
  const exited = new Promise<void>(resolve => {
    markExited = resolve
  })
  const startedAt = Date.now()
  let child!: MeasuredChild
  let run!: Run
  const proc = Bun.spawn([binary, ...args], {
    cwd: options.cwd,
    // Siempre se pone, aunque vaya vacía: así no se hereda la de un emberh lanzado desde otro.
    env: { ...options.env, [LABEL_ENV]: safeCommand(options.label ?? '') },
    stdio: ['pipe', options.outputFd, options.outputFd],
    detached: options.detached,
    onExit(sub, code, signal) {
      run.endedAt = Date.now()
      run.exitCode = code
      run.signal = signal === null ? null : String(signal)
      run.pressureEnd = readPressure()
      const usage = sub.resourceUsage()
      if (usage) {
        run.usage = {
          cpuUserMs: Number(usage.cpuTime.user) / 1000,
          cpuSysMs: Number(usage.cpuTime.system) / 1000,
          // El kernel cuenta en bloques de 512 bytes.
          diskReadBytes: Number(usage.ops.in) * 512,
          diskWriteBytes: Number(usage.ops.out) * 512,
        }
        // Al arrancar, el kernel apunta al hijo el pico de memoria de emberh: el dato solo vale si lo supera de sobra.
        if (usage.maxRSS > parentPeak * 1.1) run.memBytes = Math.max(run.memBytes, usage.maxRSS)
      }
      markExited()
      child.emit('exit', code, signal)
    },
  })
  child = new MeasuredChild(proc.pid, proc.stdin)
  run = {
    startedAt,
    pid: proc.pid,
    exitCode: null,
    signal: null,
    memBytes: 0,
    pressureStart,
    seen: new Map(),
    samples: 0,
    exited,
    isBackgrounded: () => false,
  }
  entryFor(id).run = run
  startSampler(run)
  return child as unknown as ChildProcess
}

/** Para no esperar al final de un comando que se ha ido a segundo plano. */
export function trackCommandStatus(id: string, isBackgrounded: () => boolean): void {
  const run = entries.get(id)?.run
  if (run) run.isBackgrounded = isBackgrounded
}

/** Qué está haciendo un comando en marcha de esta sesión, según su última foto. */
export function commandLive(id: string | undefined): CommandLive | undefined {
  return id === undefined ? undefined : entries.get(id)?.run?.live
}

// ---------------------------------------------------------------------------
// Resultado y registro
// ---------------------------------------------------------------------------

const round = (n: number) => Math.round(n * 10) / 10

function buildMetrics(entry: Entry & { run: Run }, requestedAt: number, calledAt: number, readyAt: number): CommandMetrics {
  const { run, phases } = entry
  const end = run.endedAt ?? readyAt
  const pressure =
    run.pressureStart && run.pressureEnd
      ? {
          cpu: round((run.pressureEnd.cpu - run.pressureStart.cpu) / 1000),
          io: round((run.pressureEnd.io - run.pressureStart.io) / 1000),
          memory: round((run.pressureEnd.memory - run.pressureStart.memory) / 1000),
        }
      : undefined
  const top = [...run.seen].sort((a, b) => b[1] - a[1])[0]?.[0]
  const space = top?.indexOf(' ') ?? -1
  return {
    totalMs: Math.max(0, Math.max(readyAt, end) - requestedAt),
    queueMs: Math.max(0, calledAt - requestedAt),
    preHooksMs: phases.preHooksMs ?? 0,
    permissionMs: phases.permissionMs ?? 0,
    execMs: end - run.startedAt,
    afterMs: Math.max(0, readyAt - end),
    exitCode: run.exitCode,
    signal: run.signal,
    ...(run.usage
      ? {
          cpuUserMs: round(run.usage.cpuUserMs!),
          cpuSysMs: round(run.usage.cpuSysMs!),
          diskReadBytes: run.usage.diskReadBytes,
          diskWriteBytes: run.usage.diskWriteBytes,
        }
      : { partial: true as const }),
    ...(run.memBytes > 0 && { memBytes: run.memBytes }),
    ...(pressure && { pressureMs: pressure }),
    ...(top && { waitingOn: top.slice(0, space) as WaitKind, waitingProc: top.slice(space + 1) }),
    samples: run.samples,
  }
}

const MAX_COMMAND_CHARS = 2000

/** El comando tal como se guarda: sin claves reconocibles y recortado. */
export function safeCommand(command: string): string {
  return redactSecrets(command)
    .replace(/((?:password|passwd|secret|token|api[_-]?key|authorization)["']?\s*[=:]\s*["']?(?:bearer\s+|basic\s+)?)[^\s"'&|;]+/gi, '$1[REDACTED]')
    .replace(/(--?(?:password|passwd|token|secret|api-key)\s+["']?)[^\s"']+/gi, '$1[REDACTED]')
    .replace(/(sshpass\s+-p\s*["']?)[^\s"']+/g, '$1[REDACTED]')
    .replace(/(\/\/[^\s/:@]+:)[^\s/@]+@/g, '$1[REDACTED]@')
    .slice(0, MAX_COMMAND_CHARS)
}

export function commandMetricsDir(): string {
  return join(getClaudeConfigHomeDir(), 'bash-metrics')
}

async function writeRecord(record: Record<string, unknown>, at: Date): Promise<void> {
  try {
    const two = (n: number) => String(n).padStart(2, '0')
    const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
    await mkdir(commandMetricsDir(), { recursive: true, mode: 0o700 })
    // Una sola escritura en modo añadir: varias sesiones comparten el fichero sin pisarse.
    await appendFile(join(commandMetricsDir(), `${day}.jsonl`), JSON.stringify(record) + '\n', { mode: 0o600 })
  } catch (error) {
    logForDebugging(`bash-metrics: ${errorMessage(error)}`)
  }
}

export type CommandInfo = {
  command: string
  description?: string
  cwd: string
  agentId?: string
  /** Cuándo lo pidió el modelo. */
  requestedAt: number
  /** Cuándo le tocó el turno. */
  calledAt: number
}

const KILL_GRACE_MS = 250

/**
 * Cierra la medida de un comando: devuelve lo que se enseña y escribe su línea. Si se fue a segundo plano no hay
 * nada que enseñar todavía (null) y la línea se escribe cuando termine. null también si el comando no llegó a correr.
 */
export async function settleCommandMetrics(id: string, info: CommandInfo): Promise<CommandMetrics | null> {
  const entry = entries.get(id)
  entries.delete(id)
  if (!entry?.run) return null
  const { run } = entry
  const measured = { ...entry, run }
  const readyAt = Date.now()

  const record = async (metrics: CommandMetrics, background: boolean) => {
    const leftover = run.endedAt ? await countSession(run.pid) : undefined
    await writeRecord(
      {
        v: 2,
        ts: new Date(run.startedAt).toISOString(),
        sessionId: getSessionId(),
        toolUseId: id,
        ...(info.agentId && { agentId: info.agentId }),
        cwd: info.cwd,
        command: safeCommand(info.command),
        ...(info.description && { description: safeCommand(info.description) }),
        background,
        ...metrics,
        ...(leftover !== undefined && { leftover }),
      },
      new Date(run.startedAt),
    )
  }

  if (!run.endedAt && !run.isBackgrounded()) {
    // Matado por tiempo o por la persona: el resultado sale antes de que el kernel recoja el proceso.
    await Promise.race([run.exited, new Promise(resolve => setTimeout(resolve, KILL_GRACE_MS))])
  }
  if (!run.endedAt) {
    void run.exited.then(() => record(buildMetrics(measured, info.requestedAt, info.calledAt, run.endedAt!), true))
    return null
  }
  const metrics = buildMetrics(measured, info.requestedAt, info.calledAt, readyAt)
  void record(metrics, false)
  return metrics
}

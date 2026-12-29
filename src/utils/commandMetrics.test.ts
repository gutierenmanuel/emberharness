import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  classifyWait,
  commandMetricsDir,
  mainLeaf,
  noteCommandPhase,
  parsePressure,
  parseStat,
  safeCommand,
  settleCommandMetrics,
} from './commandMetrics.js'
import { getClaudeConfigHomeDir } from './envUtils.js'
import { exec } from './Shell.js'

describe('lectura de /proc', () => {
  test('stat con espacios y paréntesis en el nombre', () => {
    expect(parseStat('12 (a (b) c) S 1 12 7 0')).toEqual({ name: 'a (b) c', state: 'S', session: 7 })
  })
  test('presión: solo la línea some', () => {
    expect(parsePressure('some avg10=0.00 avg60=0.00 avg300=0.00 total=123\nfull avg10=0.00 total=9')).toBe(123)
  })
  test('a qué espera', () => {
    expect(classifyWait('R', '0')).toBe('cpu')
    expect(classifyWait('D', 'folio_wait_bit')).toBe('disco')
    expect(classifyWait('S', 'hrtimer_nanosleep')).toBe('pausa')
    expect(classifyWait('S', 'futex_do_wait')).toBe('candado')
    expect(classifyWait('S', 'do_poll.constprop.0')).toBe('red')
    expect(classifyWait('S', 'wait_woken', '/dev/pts/3')).toBe('teclado')
    expect(classifyWait('S', 'anon_pipe_read')).toBe('otro')
  })
  test('en una tubería manda el que trabaja o el que sabe a qué espera', () => {
    expect(mainLeaf([{ kind: 'otro', n: 'head' }, { kind: 'red', n: 'curl' }])?.n).toBe('curl')
    expect(mainLeaf([{ kind: 'red', n: 'curl' }, { kind: 'cpu', n: 'jq' }])?.n).toBe('jq')
  })
})

test('el comando se guarda sin claves', () => {
  const out = safeCommand(
    `PGPASSWORD=uno curl -H "Authorization: Bearer dos" --token tres https://ana:cuatro@x.es; sshpass -p 'cinco' ssh x`,
  )
  for (const secret of ['uno', 'dos', 'tres', 'cuatro', 'cinco']) expect(out).not.toContain(secret)
  expect(out).toContain('curl -H')
  expect(safeCommand('x'.repeat(5000))).toHaveLength(2000)
})

describe('comandos reales', () => {
  const previous = process.env.CLAUDE_CONFIG_DIR
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'bash-metrics-'))
    process.env.CLAUDE_CONFIG_DIR = dir
    getClaudeConfigHomeDir.cache.clear?.()
  })
  afterAll(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    getClaudeConfigHomeDir.cache.clear?.()
    rmSync(dir, { recursive: true, force: true })
  })

  const run = (id: string, command: string, timeout = 20_000) =>
    exec(command, new AbortController().signal, 'bash', { timeout, metricsId: id, preventCwdChanges: true })
  const settle = (id: string, command: string) =>
    settleCommandMetrics(id, { command, cwd: '/tmp', requestedAt: Date.now(), calledAt: Date.now() })
  const record = async (id: string) => {
    for (let i = 0; i < 100; i++) {
      const files = (() => {
        try {
          return readdirSync(commandMetricsDir())
        } catch {
          return []
        }
      })()
      const lines = files.flatMap(f => readFileSync(join(commandMetricsDir(), f), 'utf8').trim().split('\n'))
      const found = lines.map(l => JSON.parse(l)).find(r => r.toolUseId === id)
      if (found) return found
      await Bun.sleep(50)
    }
    throw new Error(`sin línea para ${id}`)
  }

  test('CPU, salida y código de error', async () => {
    const command = `python3 -c 'sum(range(15000000))'; echo hola; exit 3`
    const result = await (await run('a', command)).result
    expect(result.code).toBe(3)
    expect(result.stdout.trim()).toBe('hola')
    noteCommandPhase('a', 'preHooksMs', 5)
    const m = (await settle('a', command))!
    expect(m.exitCode).toBe(3)
    expect(m.cpuUserMs! + m.cpuSysMs!).toBeGreaterThan(100)
    expect(m.preHooksMs).toBe(5)
    const saved = await record('a')
    expect(saved).toMatchObject({ v: 2, exitCode: 3, background: false, command, leftover: 0 })
    expect(statSync(commandMetricsDir()).mode & 0o777).toBe(0o700)
  })

  test('un comando sin gasto no hereda la memoria de emberh', async () => {
    const ballast = Buffer.alloc(300 * 1024 * 1024, 1)
    await (await run('b', 'true')).result
    const m = (await settle('b', 'true'))!
    expect(m.memBytes ?? 0).toBeLessThan(100 * 1024 * 1024)
    expect(ballast.length).toBeGreaterThan(0)
  })

  test('tampoco hereda un pico de memoria que emberh ya soltó', async () => {
    const MB = 1024 * 1024
    const peak = (() => {
      const ballast = Buffer.alloc(400 * MB, 1)
      return ballast.length > 0 ? process.memoryUsage.rss() : 0
    })()
    for (let i = 0; i < 100 && process.memoryUsage.rss() > peak - 300 * MB; i++) {
      Bun.gc(true)
      await Bun.sleep(20)
    }
    expect(process.memoryUsage.rss()).toBeLessThan(peak - 300 * MB)
    await (await run('g', 'true')).result
    const m = (await settle('g', 'true'))!
    expect(m.memBytes ?? 0).toBeLessThan(100 * MB)
  })

  test('dice a qué espera y cuenta lo que deja vivo', async () => {
    const command = 'sleep 3 & sleep 1.5'
    await (await run('c', command)).result
    const m = (await settle('c', command))!
    expect(m).toMatchObject({ waitingOn: 'pausa', waitingProc: 'sleep' })
    expect((await record('c')).leftover).toBeGreaterThanOrEqual(1)
  })

  test('matado por tiempo: se mide igual', async () => {
    const result = await (await run('d', 'sleep 20', 600)).result
    expect(result.code).toBe(143)
    const m = (await settle('d', 'sleep 20'))!
    expect(m.signal).toBe('SIGKILL')
    expect(m.execMs).toBeLessThan(3000)
  })

  test('en segundo plano no enseña nada y se registra al acabar', async () => {
    const shell = await run('e', 'sleep 0.8')
    shell.background('tarea-e')
    expect(await settle('e', 'sleep 0.8')).toBeNull()
    expect(await record('e')).toMatchObject({ background: true, exitCode: 0 })
  })

  test('sin metricsId o apagado no se mide', async () => {
    process.env.FNHARNESS_BASH_METRICS = '0'
    try {
      expect((await (await run('f', 'echo ok')).result).stdout.trim()).toBe('ok')
      expect(await settle('f', 'echo ok')).toBeNull()
    } finally {
      delete process.env.FNHARNESS_BASH_METRICS
    }
  })
})

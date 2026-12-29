import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  classifyWait,
  commandLive,
  describeLive,
  describeNow,
  type ProcSample,
  type TreeSample,
  type WaitKind,
} from './commandMetrics.js'
import { getClaudeConfigHomeDir } from './envUtils.js'
import { commandFromShellArgs, readLiveCommands } from './liveCommands.js'
import { exec } from './Shell.js'

const proc = (pid: number, name: string, kind: WaitKind, cpuMs: number, leaf = true): ProcSample => ({
  pid,
  parent: 0,
  name,
  kind,
  cpuMs,
  ownCpuMs: cpuMs,
  rss: 1000,
  leaf,
})
const photo = (at: number, ...procs: ProcSample[]): TreeSample => ({
  at,
  rss: 0,
  cpuMs: procs.reduce((total, p) => total + p.cpuMs, 0),
  procs,
})

describe('qué hace ahora', () => {
  test('trabaja quien gastó CPU desde la foto anterior, aunque ahora se le vea parado', () => {
    const before = photo(0, proc(1, 'tail', 'otro', 0), proc(2, 'tsc', 'red', 100))
    const now = photo(1000, proc(1, 'tail', 'otro', 0), proc(2, 'tsc', 'red', 900))
    expect(describeNow(now, before)).toEqual({ waitingOn: 'cpu', waitingProc: 'tsc', pid: 2 })
  })
  test('espera quien apenas gastó, aunque se le pille despierto', () => {
    const before = photo(0, proc(1, 'bash', 'cpu', 10), proc(2, 'sleep', 'pausa', 0))
    const now = photo(1000, proc(1, 'bash', 'cpu', 20), proc(2, 'sleep', 'pausa', 0))
    expect(describeNow(now, before)).toEqual({ waitingOn: 'pausa', waitingProc: 'sleep', pid: 2 })
  })
  test('sin foto anterior vale lo que se ve, y sin procesos no hay nada que decir', () => {
    expect(describeNow(photo(0, proc(1, 'curl', 'red', 0)))).toEqual({ waitingOn: 'red', waitingProc: 'curl', pid: 1 })
    expect(describeNow(photo(0))).toBeUndefined()
  })
  test('leer de un socket (adb) es esperar red, no «otro»', () => {
    expect(classifyWait('S', 'wait_woken', 'socket:[1]')).toBe('red')
    expect(classifyWait('S', 'wait_woken', '/dev/pts/3')).toBe('teclado')
  })
})

describe('procesos que se enseñan en el bloque', () => {
  const programs = (now: TreeSample, before?: TreeSample) => describeLive(now, before, 1000)!.programs
  test('una línea por programa, en el orden en que arrancaron y sin el shell que los lanza', () => {
    const now = photo(0, proc(30, 'tail', 'otro', 0), proc(10, 'zsh', 'otro', 0, false), proc(20, 'curl', 'red', 0))
    expect(programs(now).map(p => [p.name, p.kind])).toEqual([
      ['curl', 'red'],
      ['tail', 'otro'],
    ])
  })
  test('uno parado que tiene hijos los espera a ellos, no a la red', () => {
    const now = photo(0, proc(10, 'node', 'red', 0, false), proc(20, 'curl', 'red', 0))
    expect(programs(now).map(p => [p.name, p.kind])).toEqual([
      ['node', 'otro'],
      ['curl', 'red'],
    ])
  })
  test('un shell que trabaja él mismo sí sale', () => {
    expect(programs(photo(0, proc(10, 'zsh', 'cpu', 900))).map(p => p.name)).toEqual(['zsh'])
  })
  test('varios procesos del mismo programa van sumados', () => {
    const before = photo(0, proc(1, 'chromium', 'candado', 0, false), proc(2, 'chromium', 'candado', 100))
    const now = photo(1000, proc(1, 'chromium', 'candado', 0, false), proc(2, 'chromium', 'candado', 600))
    expect(programs(now, before)).toEqual([
      { name: 'chromium', count: 2, kind: 'cpu', cpuShare: 0.5, memBytes: 2000 },
    ])
  })
  test('cada programa lleva su propia CPU: uno trabaja y el otro espera', () => {
    const before = photo(0, proc(1, 'tsc', 'red', 0), proc(2, 'tee', 'otro', 0))
    const now = photo(1000, proc(1, 'tsc', 'red', 1500), proc(2, 'tee', 'otro', 10))
    expect(programs(now, before).map(p => [p.name, p.kind, p.cpuShare])).toEqual([
      ['tsc', 'cpu', 1.5],
      ['tee', 'otro', 0.01],
    ])
  })
})

test('lo que no es un comando de una sesión se ignora', () => {
  expect(commandFromShellArgs(['node', 'servidor-mcp.js'])).toBeNull()
  expect(commandFromShellArgs([])).toBeNull()
})

describe('comandos reales', () => {
  const previous = process.env.CLAUDE_CONFIG_DIR
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'live-commands-'))
    process.env.CLAUDE_CONFIG_DIR = dir
    getClaudeConfigHomeDir.cache.clear?.()
  })
  afterAll(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previous
    getClaudeConfigHomeDir.cache.clear?.()
    rmSync(dir, { recursive: true, force: true })
  })

  const me = [{ pid: process.pid, name: 'esta' }]
  const start = (id: string, command: string, label?: string) =>
    exec(command, new AbortController().signal, 'bash', {
      timeout: 20_000,
      metricsId: id,
      label,
      preventCwdChanges: true,
    })

  test('se ve su descripción, su comando y a qué espera; al acabar desaparece', async () => {
    const shell = await start('l1', 'sleep 1.2', 'Espera un poco')
    await Bun.sleep(700)
    const { commands, sessions } = await readLiveCommands(undefined, me)
    expect(sessions).toBe(1)
    expect(commands).toHaveLength(1)
    expect(commands[0]).toMatchObject({
      session: 'esta',
      description: 'Espera un poco',
      command: 'sleep 1.2',
      now: { waitingOn: 'pausa', waitingProc: 'sleep' },
    })
    expect(commands[0]!.elapsedMs).toBeGreaterThan(300)
    expect(commandLive('l1')!.programs).toMatchObject([{ name: 'sleep', count: 1, kind: 'pausa' }])
    await shell.result
    expect((await readLiveCommands(undefined, me)).commands).toEqual([])
  })

  test('con dos fotos dice quién trabaja y cuánta CPU gasta', async () => {
    const shell = await start('l2', `python3 -c 'while True: pass' & sleep 1.8; kill $!`)
    await Bun.sleep(600)
    const first = await readLiveCommands(undefined, me)
    await Bun.sleep(600)
    const { commands } = await readLiveCommands(first, me)
    expect(commands[0]!.now).toMatchObject({ waitingOn: 'cpu', waitingProc: 'python3' })
    expect(commands[0]!.cpuShare).toBeGreaterThan(0.3)
    await shell.result
  })

  test('el bloque de un comando no enseña los procesos de otro que corre a la vez', async () => {
    const one = await start('l5', 'sleep 1')
    const other = await start('l6', `python3 -c 'import time; time.sleep(1)'`)
    await Bun.sleep(700)
    expect(commandLive('l5')!.programs.map(p => p.name)).toEqual(['sleep'])
    expect(commandLive('l6')!.programs.map(p => p.name)).toEqual(['python3'])
    await Promise.all([one.result, other.result])
  })

  test('un programa de Node sale con su nombre', async () => {
    const script = join(dir, 'espera.js')
    writeFileSync(script, 'setTimeout(() => {}, 900)')
    const shell = await start('l4', `node ${script}`)
    await Bun.sleep(600)
    const { commands } = await readLiveCommands(undefined, me)
    expect(commands[0]!.now.waitingProc).toBe('espera.js')
    await shell.result
  })

  test('el comando se lee tal cual con tuberías, comillas y heredoc', async () => {
    for (const command of [
      'sleep 0.6 | cat',
      `sleep 0.6; echo "a 'b' $HOME"`,
      `cat <<'EOF' > /dev/null\nuno 'dos'\nEOF\nsleep 0.6`,
    ]) {
      const shell = await start('l3', command)
      await Bun.sleep(300)
      expect((await readLiveCommands(undefined, me)).commands[0]?.command).toBe(command)
      await shell.result
    }
  })
})

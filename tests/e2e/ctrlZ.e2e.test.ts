/**
 * Ctrl+Z en la TUI real (pseudo-terminal): jamás suspende la sesión (el proceso no pasa a estado
 * `T` en /proc/<pid>/stat) y deshace el texto del prompt. Un segundo caso, en una TTY en modo
 * cocinado (ISIG encendido, donde el núcleo SÍ manda SIGTSTP), comprueba el guardián de SIGTSTP
 * frente a un control sin guardián que sí se para.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { APP_DIR, fakeEnv, hasCli, makeSandbox, startFakeOpenAI } from './harness.js'
import { startTui } from './tui.js'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Estado de /proc/<pid>/stat (R, S, D, T, Z…); '' si el proceso ya no existe. */
function procState(pid: number): string {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3)
  } catch {
    return ''
  }
}

function children(pid: number): number[] {
  try {
    return readdirSync(`/proc/${pid}/task`).flatMap(t =>
      readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8').split(/\s+/).filter(Boolean).map(Number),
    )
  } catch {
    return []
  }
}

/** Descendiente de `root` cuyo ejecutable cumple `pred` (primer nivel en anchura). */
function findDescendant(root: number, pred: (cmdline: string) => boolean): number | undefined {
  const queue = [root]
  while (queue.length) {
    const p = queue.shift()!
    for (const c of children(p)) {
      let cmd = ''
      try {
        cmd = readFileSync(`/proc/${c}/cmdline`, 'utf8').replace(/\0/g, ' ')
      } catch {}
      if (pred(cmd)) return c
      queue.push(c)
    }
  }
  return undefined
}

let fake: ReturnType<typeof startFakeOpenAI>
beforeAll(() => {
  fake = startFakeOpenAI('respuesta del turno')
})
afterAll(() => fake.stop())

async function ready(tui: ReturnType<typeof startTui>) {
  await tui.waitFor(/for shortcuts|bypass|simple mode|❯|>/i, 30_000)
  await sleep(2000)
}

type Msg = { role: string; content?: unknown }
const lastUserText = () => {
  const reqs = (fake.requests as Array<{ messages?: Msg[]; stream?: boolean }>).filter(b => b.stream !== false)
  const msgs = reqs.at(-1)?.messages?.filter(m => m.role === 'user') ?? []
  return JSON.stringify(msgs.at(-1)?.content ?? '')
}

describe.skipIf(!hasCli)('Ctrl+Z en la TUI', () => {
  test('deshace el texto del prompt y el proceso nunca se para', async () => {
    const { configDir, cwd } = makeSandbox()
    // TMPDIR propio: el socket de mensajería entre sesiones (/tmp/fnharness-socks) no se registra
    // junto al de las sesiones reales de la persona.
    const tmp = mkdtempSync(join(tmpdir(), 'fnh-ctrlz-tmp-'))
    const tui = startTui(fakeEnv(fake.baseUrl, configDir, { TMPDIR: tmp }), cwd)
    try {
      await ready(tui)
      const cli = findDescendant(tui.pid, c => /(^|\/)cli(\s|$)/.test(c.trim().split(' ')[0] ?? ''))
      expect(cli).toBeDefined()

      // Con el prompt vacío y sin historial no pasa nada.
      tui.type('\x1a')
      await sleep(600)
      expect(procState(cli!)).not.toBe('T')

      tui.type('uno')
      await sleep(1000) // pausa: cierra el grupo de "uno"
      tui.type(' dos')
      await sleep(400)
      tui.type('\x1a') // deshace " dos"
      await sleep(600)
      expect(['R', 'S', 'D']).toContain(procState(cli!))

      fake.requests.length = 0
      tui.type('\r')
      await tui.waitFor('respuesta del turno', 30_000)
      const sent = lastUserText()
      expect(sent).toContain('uno')
      expect(sent).not.toContain('dos')

      // Tras enviar el historial se vacía: otro Ctrl+Z tampoco suspende.
      tui.type('\x1a')
      await sleep(600)
      expect(['R', 'S', 'D']).toContain(procState(cli!))
    } finally {
      await tui.stop()
    }
  }, 90_000)
})

describe('SIGTSTP de la terminal (ISIG encendido)', () => {
  const probe = join(APP_DIR, 'tests/e2e/fixtures/suspendGuardProbe.ts')
  /**
   * Un `bash -i` con control de trabajos dentro del pseudo-terminal: la sonda corre como trabajo en
   * primer plano de una terminal de verdad (un grupo de procesos huérfano ignora SIGTSTP, y con
   * `script -c` a secas el kernel nunca pararía ni al control).
   */
  async function run(guard: boolean) {
    const proc = Bun.spawn(['script', '-qc', 'bash --norc --noprofile -i', '/dev/null'], {
      env: { ...process.env, PROBE_GUARD: guard ? '1' : '0', PS1: '$ ' },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    let out = ''
    const dec = new TextDecoder()
    void (async () => {
      for await (const c of proc.stdout as unknown as AsyncIterable<Uint8Array>) out += dec.decode(c)
    })()
    await sleep(500)
    proc.stdin.write(`bun run ${probe}\n`)
    proc.stdin.flush()
    for (let i = 0; i < 100 && !/PROBE_READY\r?\n/.test(out); i++) await sleep(100)
    expect(out).toContain('PROBE_READY')
    const pid = findDescendant(proc.pid, c => c.includes('suspendGuardProbe'))!
    expect(pid).toBeDefined()
    proc.stdin.write('\x1a')
    proc.stdin.flush()
    await sleep(800)
    const state = procState(pid)
    try {
      process.kill(pid, 'SIGCONT')
      process.kill(pid, 'SIGKILL')
    } catch {}
    proc.kill('SIGKILL')
    await proc.exited
    return state
  }

  test('control: sin guardián el kernel para el proceso (estado T)', async () => {
    expect(await run(false)).toBe('T')
  }, 30_000)

  test('con el guardián instalado Ctrl+Z no lo para', async () => {
    expect(['R', 'S']).toContain(await run(true))
  }, 30_000)
})

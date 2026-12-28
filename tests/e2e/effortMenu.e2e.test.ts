/** Menú de /effort en la TUI real (pseudo-terminal): elegir aplica y guarda el nivel también para la sesión siguiente, Esc no cambia nada. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { fakeEnv, hasCli, makeSandbox, startFakeOpenAI } from './harness.js'
import { startTui } from './tui.js'

let fake: ReturnType<typeof startFakeOpenAI>
beforeAll(() => {
  fake = startFakeOpenAI('respuesta del turno')
})
afterAll(() => fake.stop())

const pause = (ms: number) => new Promise(r => setTimeout(r, ms))

describe.skipIf(!hasCli)('/effort en la TUI', () => {
  test('Esc no cambia nada; max se aplica, se guarda y sigue en una sesión nueva', async () => {
    const { configDir, cwd } = makeSandbox()
    const settings = join(configDir, 'settings.json')
    const saved = () => (existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')).effortLevel : undefined)
    const env: Record<string, string | undefined> = { ...fakeEnv(fake.baseUrl, configDir) }
    delete env.CLAUDE_CODE_EFFORT_LEVEL
    const tui = startTui(env, cwd)
    try {
      await tui.waitFor(/for shortcuts|bypass|simple mode|❯|>/i, 30_000)
      await pause(2000)
      tui.line('/effort')
      await tui.waitFor('Use the default effort level for your model', 30_000)
      tui.type('\x1b')
      await tui.waitFor('Effort level unchanged', 10_000)
      expect(saved()).toBeUndefined()

      tui.line('/effort')
      await pause(1500)
      // El foco empieza en auto, el último: una flecha arriba lleva a max.
      tui.type('\x1b[A')
      await pause(300)
      tui.type('\r')
      await tui.waitFor('Set effort level to max', 10_000)
      expect(saved()).toBe('max')
    } finally {
      await tui.stop()
    }

    const next = startTui(env, cwd)
    try {
      await next.waitFor(/for shortcuts|bypass|simple mode|❯|>/i, 30_000)
      await pause(2000)
      next.line('/effort status')
      await next.waitFor('Current effort level: max', 10_000)
    } finally {
      await next.stop()
    }
  }, 90_000)
})

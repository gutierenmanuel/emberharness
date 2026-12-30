/** Mantener Espacio (dictado) frente a texto tecleado muy deprisa en la TUI real: un Chati falso cuenta las pulsaciones que la sesión toma por mantenidas. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { fakeEnv, hasCli, makeSandbox, startFakeOpenAI } from './harness.js'
import { startTui } from './tui.js'

let fake: ReturnType<typeof startFakeOpenAI>
beforeAll(() => {
  fake = startFakeOpenAI('respuesta del turno')
})
afterAll(() => fake.stop())

const pause = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Acepta el dictado sin grabar nada: con él, la sesión no llega a abrir el micrófono. */
function startFakeChati() {
  const calls: string[] = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      calls.push(new URL(req.url).pathname)
      return Response.json({ ok: true, text: '', mic: 'falso', stt_ms: 1 })
    },
  })
  return { port: String(server.port), calls, stop: () => server.stop(true) }
}

describe.skipIf(!hasCli)('Espacio mantenido en la TUI', () => {
  test('el texto tecleado muy deprisa llega con todos sus espacios y no arranca el dictado', async () => {
    const { configDir, cwd } = makeSandbox()
    const chati = startFakeChati()
    const tui = startTui({ ...fakeEnv(fake.baseUrl, configDir), CHATI_PORT: chati.port }, cwd)
    try {
      await tui.waitFor(/for shortcuts|bypass|simple mode|❯|>/i, 30_000)
      await pause(2000)
      const frase = 'ahora ya no se lanza en la terminal que tengo activa y se escribe muy mal A B C D E F'
      for (const c of frase) {
        tui.type(c)
        await pause(3)
      }
      await pause(500)
      tui.type('\r')
      await tui.waitFor('respuesta del turno', 20_000)
      expect(JSON.stringify(fake.requests)).toContain(frase)
      expect(chati.calls).toEqual([])
    } finally {
      await tui.stop()
      chati.stop()
    }
  }, 90_000)

  test('mantener Espacio sigue arrancando el dictado, también con texto delante', async () => {
    const { configDir, cwd } = makeSandbox()
    const chati = startFakeChati()
    const tui = startTui({ ...fakeEnv(fake.baseUrl, configDir), CHATI_PORT: chati.port }, cwd)
    try {
      await tui.waitFor(/for shortcuts|bypass|simple mode|❯|>/i, 30_000)
      await pause(2000)
      tui.type('hola')
      await pause(300)
      for (let i = 0; i < 25; i++) {
        tui.type(' ')
        await pause(40)
      }
      await pause(1500)
      expect(chati.calls).toEqual(['/v1/dictado/start', '/v1/dictado/stop'])
    } finally {
      await tui.stop()
      chati.stop()
    }
  }, 90_000)
})

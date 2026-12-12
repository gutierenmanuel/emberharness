import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { QueuedCommand } from '../types/textInputTypes.js'
import { DictationController, type DictationIO } from './externalDictation.js'
import { createVoiceInputBridge } from './voiceInputBridge.js'
import { createVoiceListener } from './voiceListenRuntime.js'
import {
  getVoiceLive,
  voiceLiveDiscard,
  voiceLivePartial,
  voiceLivePartialEnd,
  voiceLiveReady,
  voiceLiveReset,
  voiceLiveSent,
} from './voiceLiveState.js'

/** Prompt falso con el mismo contrato que el REPL. */
function setup(initial = '') {
  const p = { input: initial, cursor: initial.length }
  const io: DictationIO = {
    getInput: () => p.input,
    getCursor: () => p.cursor,
    setInputWithCursor: (v, c) => {
      p.input = v
      p.cursor = c
    },
    isIdle: () => true,
  }
  const ctl = new DictationController({ ttlMs: 60_000 })
  ctl.registerHost(io)
  const bridge = createVoiceInputBridge(ctl)
  const detach = bridge.attach()
  /** La persona teclea: cambia el prompt y el hook del REPL avisa al controlador. */
  const type = (v: string) => {
    p.input = v
    p.cursor = v.length
    ctl.syncInput()
  }
  return { p, ctl, bridge, detach, type }
}

const part = (text: string, stableLen: number, turn = '1:1') => voiceLivePartial({ text, stableLen, mic: 'omi', turn })

beforeEach(() => voiceLiveReset())
afterEach(() => voiceLiveReset())

describe('voiceInputBridge: el texto de voz dentro del prompt', () => {
  test('prompt vacío: confirmado normal y la cola provisional tenue; al enviar se retira', () => {
    const { p, ctl, bridge, detach } = setup()
    voiceLiveReady()
    part('quiero que mires', 10)
    expect(p.input).toBe('quiero que mires')
    expect(ctl.getInterimRange()).toEqual({ start: 11, end: 16 }) // «mires» en gris
    expect(getVoiceLive().where).toBe('input')
    part('quiero que mires el panel', 25)
    expect(p.input).toBe('quiero que mires el panel')
    expect(ctl.getInterimRange()).toBeNull() // todo confirmado: color normal
    voiceLivePartialEnd({ turn: '1:1', kept: true })
    part('de voz', 0, '1:2')
    expect(p.input).toBe('quiero que mires el panel de voz')
    expect(ctl.getInterimRange()).toEqual({ start: 26, end: 32 })
    expect(bridge.takenOver()).toBe(false)
    voiceLiveSent(32) // la utterance ya va a la cola: el prompt queda como estaba
    expect(p.input).toBe('')
    expect(ctl.isActive()).toBe(false)
    expect(bridge.mode()).toBe('none')
    detach()
  })

  test('si la persona ya estaba escribiendo, su texto no se toca: la voz va a la línea de arriba', () => {
    const { p, ctl, detach } = setup('mi texto a medias')
    voiceLiveReady()
    part('hola que tal', 5)
    expect(p.input).toBe('mi texto a medias')
    expect(ctl.isActive()).toBe(false)
    expect(getVoiceLive().where).toBe('line')
    voiceLiveDiscard()
    expect(p.input).toBe('mi texto a medias')
    detach()
  })

  test('si teclea encima, el texto pasa a ser suyo: takenOver y no se borra al acabar', () => {
    const { p, bridge, detach, type } = setup()
    voiceLiveReady()
    part('apunta esto', 6)
    type('apunta esto ya')
    expect(bridge.takenOver()).toBe(true)
    part('apunta esto por favor', 11) // más parciales no le pisan lo escrito
    expect(p.input).toBe('apunta esto ya')
    expect(getVoiceLive().where).toBe('taken')
    voiceLiveSent(10)
    expect(p.input).toBe('apunta esto ya')
    detach()
  })

  test('un dictado F9 activo tiene prioridad: la voz va a la línea', () => {
    const { p, ctl, detach } = setup()
    ctl.handle({ type: 'dictation', op: 'begin', id: 'f9' })
    voiceLiveReady()
    part('hola', 4)
    expect(p.input).toBe('')
    expect(getVoiceLive().where).toBe('line')
    detach()
  })

  test('al desconectar (escucha off) se retira el texto de voz', () => {
    const { p, detach } = setup()
    voiceLiveReady()
    part('algo dicho', 4)
    expect(p.input).toBe('algo dicho')
    detach()
    expect(p.input).toBe('')
  })
})

describe('listener con hijo falso: parciales al prompt y utterance a la cola', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'voice-bridge-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  async function until(cond: () => boolean, ms = 8000): Promise<void> {
    const t0 = Date.now()
    while (!cond()) {
      if (Date.now() - t0 > ms) throw new Error('timeout esperando condicion')
      await new Promise(r => setTimeout(r, 5))
    }
  }

  function child(): string {
    const py = join(dir, 'fake.py')
    writeFileSync(
      py,
      `
import json, time
def emit(ev):
    print(json.dumps(ev), flush=True)
emit({"type": "ready"})
time.sleep(0.2)
emit({"type": "partial", "text": "revisa el", "stable_len": 6, "mic": "omi", "turn": "1:1"})
time.sleep(0.1)
emit({"type": "partial", "text": "revisa el build", "stable_len": 9, "mic": "omi", "turn": "1:1"})
emit({"type": "partial_end", "mic": "omi", "turn": "1:1", "kept": True})
time.sleep(0.5)
emit({"type": "utterance", "text": "revisa el build", "mic": "omi", "t0": 0, "t1": 1, "fragments": 1})
time.sleep(5)
`,
    )
    return py
}

  async function run(typeOver: boolean) {
    const s = setup()
    s.detach() // el listener conecta su propio puente
    const queued: QueuedCommand[] = []
    const seenInput: string[] = []
    const l = createVoiceListener({
      cmd: `python3 -u ${child()}`,
      lockPath: join(dir, 'l.lock'),
      log: () => {},
      enqueue: c => queued.push(c),
      queue: { getAll: () => queued, remove: () => {} },
      inputBridge: s.bridge,
    })
    expect(l.start()).toEqual({ started: true })
    await until(() => s.p.input === 'revisa el build')
    seenInput.push(s.p.input)
    if (typeOver) s.type('revisa el build y el deploy')
    await until(() => getVoiceLive().phase === 'sent' || getVoiceLive().phase === 'kept')
    const out = { queued: queued.map(c => c.value), input: s.p.input, phase: getVoiceLive().phase, seenInput }
    l.stop()
    return out
  }

  test('sin teclear: el texto se ve en el prompt y al cerrar la frase va a la cola y se limpia', async () => {
    const r = await run(false)
    expect(r.seenInput).toEqual(['revisa el build'])
    expect(r.queued).toEqual(['revisa el build'])
    expect(r.input).toBe('')
    expect(r.phase).toBe('sent')
  })

  test('tecleando encima: no se envía sola y el prompt conserva lo escrito', async () => {
    const r = await run(true)
    expect(r.queued).toEqual([])
    expect(r.input).toBe('revisa el build y el deploy')
    expect(r.phase).toBe('kept')
  })
})

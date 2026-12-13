import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { existsSync, readFileSync } from 'fs'
import { call, describeStart, formatEstado, parseEscuchaArgs } from './escucha.js'
import { applySessionConfig, normalizeValue, requiresConfirmation, readSessionConfig, type SessionConfigHost } from '../../utils/sessionConfig.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { clearCommandQueue, getCommandQueue } from '../../utils/messageQueueManager.js'
import { externalDictation, parseDictationRequest, type DictationIO } from '../../utils/externalDictation.js'
import { getVoiceLive, voiceLineView, voiceLiveReset } from '../../utils/voiceLiveState.js'
import { setSpeechStartHandler, stopVoiceListen, voiceListenStatus, voiceStatusJson, type VoiceStatus } from '../../utils/voiceListenRuntime.js'

const SECRET = 'texto secreto que no debe salir'
const base: VoiceStatus = { running: true, ready: true, pid: 1, restarts: 0, utterances: 0, lockHeld: true, speaking: false, lastMic: null, lastAt: null, focus: null, routed: 0, glued: 0, mode: 'on' }

const saved = { cmd: process.env.FNHARNESS_VOICE_CMD, xdg: process.env.XDG_RUNTIME_DIR }
let dir: string | null = null
afterEach(() => {
  stopVoiceListen()
  clearCommandQueue()
  if (saved.cmd === undefined) delete process.env.FNHARNESS_VOICE_CMD
  else process.env.FNHARNESS_VOICE_CMD = saved.cmd
  if (saved.xdg === undefined) delete process.env.XDG_RUNTIME_DIR
  else process.env.XDG_RUNTIME_DIR = saved.xdg
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

function fakeVoice(): void {
  dir = mkdtempSync(join(tmpdir(), 'escucha-'))
  process.env.XDG_RUNTIME_DIR = dir
  const script = join(dir, 'fake.py')
  writeFileSync(
    script,
    `import json, sys, time
print(json.dumps({"type":"ready"}), flush=True)
print(json.dumps({"type":"speech_start","mic":"omi"}), flush=True)
print(json.dumps({"type":"utterance","text":"${SECRET}","mic":"omi"}), flush=True)
time.sleep(30)
`,
  )
  process.env.FNHARNESS_VOICE_CMD = `python3 -u ${script}`
}

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout')
    await new Promise(r => setTimeout(r, 20))
  }
}

describe('parseEscuchaArgs', () => {
  test('on, off, estado y vacío', () => {
    expect(parseEscuchaArgs('on')).toBe('on')
    expect(parseEscuchaArgs(' OFF ')).toBe('off')
    expect(parseEscuchaArgs('estado')).toBe('estado')
    expect(parseEscuchaArgs('ptt')).toBe('ptt')
    expect(parseEscuchaArgs(' PTT ')).toBe('ptt')
    expect(parseEscuchaArgs('pulsar para hablar')).toBe('ptt')
    expect(parseEscuchaArgs('')).toBe('estado')
    expect(parseEscuchaArgs('xyz')).toBeNull()
  })
})

describe('formatEstado / voiceStatusJson', () => {
  test('apagada, escuchando, hablando; la última frase es solo mic y hora', () => {
    expect(formatEstado({ ...base, running: false })).toBe('Escucha: apagada')
    expect(formatEstado(base)).toContain('escuchando')
    expect(formatEstado(base)).toContain('sin frases todavía')
    const at = new Date(2026, 10, 21, 9, 5, 7).getTime()
    const talking = formatEstado({ ...base, speaking: true, utterances: 2, lastMic: 'omi', lastAt: at })
    expect(talking).toContain('hablando')
    expect(talking).toContain('omi a las 09:05:07')
    expect(voiceStatusJson({ ...base, speaking: true, lastMic: 'omi', lastAt: at })).toEqual({ listening: true, speaking: true, last: { mic: 'omi', at }, focus: null, mode: 'on' })
    expect(voiceStatusJson({ ...base, running: false })).toEqual({ listening: false, speaking: false, last: null, focus: null, mode: null })
    expect(voiceStatusJson({ ...base, ready: false }).listening).toBe(false)
  })
  test('describeStart cubre cada motivo', () => {
    expect(describeStart({ kind: 'started' })).toContain('encendida')
    expect(describeStart({ kind: 'started' }, 'ptt')).toContain('modo ptt')
    expect(describeStart({ kind: 'same' }, 'ptt')).toContain('ya estaba en modo ptt')
    expect(describeStart({ kind: 'switched', from: 'on' }, 'ptt')).toContain('Cambio a modo ptt')
    expect(describeStart({ kind: 'switched', from: 'ptt' }, 'on')).toContain('Cambio a escucha continua')
    expect(describeStart({ kind: 'failed', reason: 'locked' })).toContain('otra sesión')
    expect(describeStart({ kind: 'failed', reason: 'no_dictation' }, 'ptt')).toContain('FNHARNESS_DICTATION=0')
  })
})

describe('/escucha con hijo falso', () => {
  test('on → estado (sin texto) → off', async () => {
    fakeVoice()
    const ctx = {} as never
    expect(((await call('on', ctx)) as { value: string }).value).toContain('encendida')
    await until(() => getCommandQueue().length >= 1 && voiceListenStatus().lastMic !== null)
    expect(getCommandQueue()[0]!.value).toBe(SECRET)
    const estado = ((await call('estado', ctx)) as { value: string }).value
    expect(estado).toContain('escuchando')
    expect(estado).toContain('omi a las')
    expect(estado).not.toContain(SECRET)
    expect(((await call('on', ctx)) as { value: string }).value).toContain('ya estaba')
    expect(((await call('off', ctx)) as { value: string }).value).toBe('Escucha apagada.')
    expect(voiceListenStatus().running).toBe(false)
    expect(((await call('estado', ctx)) as { value: string }).value).toBe('Escucha: apagada')
  })
})

describe('op voiceListen en SessionConfig', () => {
  const mkHost = (): SessionConfigHost => {
    let st = getDefaultAppState()
    return { getAppState: () => st, setAppState: f => void (st = f(st)) }
  }
  const deps = { logPath: '/dev/null/nope' } // el registro nunca rompe el cambio

  test('normaliza y exige confirmación solo para encender', () => {
    expect(normalizeValue('voiceListen', 'ON')).toEqual({ ok: true, value: 'on' })
    expect(normalizeValue('voiceListen', 'no').ok).toBe(false)
    expect(normalizeValue('voiceListen', ' PTT ')).toEqual({ ok: true, value: 'ptt' })
    expect(requiresConfirmation('voiceListen', 'ptt')).toBe(true)
    expect(requiresConfirmation('voiceListen', 'on')).toBe(true)
    expect(requiresConfirmation('voiceListen', 'off')).toBe(false)
  })
  test('por el socket, encender sin confirmar no arranca; apagar sí se aplica', async () => {
    fakeVoice()
    const host = mkHost()
    const pending = await applySessionConfig({ op: 'voiceListen', value: 'on', origin: 'socket', confirmed: false }, host, deps)
    expect(pending).toMatchObject({ ok: true, applied: false, needsConfirm: true })
    expect(voiceListenStatus().running).toBe(false)
    const on = await applySessionConfig({ op: 'voiceListen', value: 'on', origin: 'tool', confirmed: true }, host, deps)
    expect(on).toMatchObject({ ok: true, applied: true, to: 'on' })
    expect(voiceListenStatus().running).toBe(true)
    expect(readSessionConfig(host.getAppState()).voiceListen).toBe('on')
    const off = await applySessionConfig({ op: 'voiceListen', value: 'off', origin: 'socket', confirmed: false }, host, deps)
    expect(off).toMatchObject({ ok: true, applied: true, needsConfirm: false, to: 'off' })
    expect(voiceListenStatus().running).toBe(false)
  })
})

describe('formatEstado con enfoque de voz', () => {
  test('muestra el destino si no es esta sesion', () => {
    expect(formatEstado({ ...base, focus: { target: 'session:9', label: 'oso naranja' }, routed: 2 })).toContain(
      'voz enfocada a oso naranja (enviadas: 2)',
    )
    expect(formatEstado({ ...base, focus: { target: 'self', label: '' } })).not.toContain('enfocada')
  })
})

describe('/escucha ptt', () => {
  const dict = (op: string, rest: Record<string, unknown> = {}) => {
    const r = parseDictationRequest({ op, id: 'd1', ...rest })
    if (typeof r === 'string') throw new Error(r)
    return externalDictation.handle(r)
  }
  /** Prompt falso registrado como host del dictado de la sesión. */
  let prompt: { input: string; sent: string[] }
  function mountPrompt(): void {
    prompt = { input: '', sent: [] }
    const io: DictationIO = {
      getInput: () => prompt.input,
      getCursor: () => prompt.input.length,
      setInputWithCursor: v => void (prompt.input = v),
      isIdle: () => true,
      submit: t => void prompt.sent.push(t),
    }
    externalDictation.registerHost(io)
  }
  function tmpRuntime(): string {
    dir = mkdtempSync(join(tmpdir(), 'escucha-ptt-'))
    process.env.XDG_RUNTIME_DIR = dir
    return join(dir, 'voz-ptt-sesion.json')
  }
  afterEach(() => {
    externalDictation.registerHost(null)
    setSpeechStartHandler(undefined)
    voiceLiveReset()
  })

  test('on y ptt cambian el modo: ptt no lanza hijo, no toma el lock y escribe el fichero de sesión', async () => {
    const file = tmpRuntime()
    process.env.FNHARNESS_VOICE_CMD = '/no/existe/hijo' // si ptt lanzara el hijo, reintentaría y lo notaríamos
    mountPrompt()
    const ctx = {} as never
    const v = async (a: string) => ((await call(a, ctx)) as { value: string }).value
    expect(await v('ptt')).toContain('modo ptt')
    const st = voiceListenStatus()
    expect(st).toMatchObject({ running: true, mode: 'ptt', pid: null, lockHeld: false, restarts: 0 })
    expect(existsSync(join(dir!, 'fnharness-voice.lock'))).toBe(false)
    const f = JSON.parse(readFileSync(file, 'utf8'))
    expect(f.pid).toBe(process.pid)
    expect(typeof f.since).toBe('number')
    expect(await v('estado')).toContain('modo ptt')
    expect(await v('ptt')).toContain('ya estaba en modo ptt')
    expect(voiceStatusJson(voiceListenStatus()).mode).toBe('ptt')
    expect(readSessionConfig(getDefaultAppState()).voiceListen).toBe('ptt')
    expect(await v('off')).toBe('Escucha apagada.')
    expect(existsSync(file)).toBe(false)
    expect(externalDictation.hasHost()).toBe(true)
  })

  test('una toma de dictado: begin corta la voz, la línea dice dictando, el end envía la frase como voz y deja el prompt como estaba', async () => {
    const file = tmpRuntime()
    mountPrompt()
    prompt.input = 'texto previo'
    const cuts: Array<{ mic: string; barge?: boolean; reason?: string }> = []
    const ctx = {} as never
    await call('ptt', ctx)
    setSpeechStartHandler(e => cuts.push({ mic: e.mic, barge: e.barge, reason: e.bargeReason }))
    expect(voiceLineView(getVoiceLive(), 0).kind).toBe('ptt-idle')

    expect(dict('begin')).toEqual({ ok: true })
    expect(cuts).toEqual([{ mic: 'dictado', barge: true, reason: 'ptt' }])
    expect(voiceLineView(getVoiceLive(), 0).kind).toBe('ptt-take')
    dict('update', { committed: 'dime la hora', interim: 'por fa' })
    expect(prompt.input).toContain('dime la hora') // se ve en el prompt mientras habla
    expect(getCommandQueue().length).toBe(0)

    expect(dict('end', { final: SECRET })).toEqual({ ok: true, sent: true })
    expect(getCommandQueue().map(c => [c.value, c.origin])).toEqual([[SECRET, { kind: 'voice', mic: 'dictado' }]])
    expect(prompt.input).toBe('texto previo') // lo dictado no se queda en el prompt ni se envía dos veces
    expect(prompt.sent).toEqual([])
    expect(voiceLineView(getVoiceLive(), 1).kind).toBe('queued')
    expect(voiceLineView(getVoiceLive(), 0).kind).toBe('sent')
    expect(voiceListenStatus()).toMatchObject({ utterances: 1, lastMic: 'dictado' })
    void file
  })

  test('toma vacía o cancelada: no se envía nada; un begin nuevo vuelve a cortar la voz', async () => {
    tmpRuntime()
    mountPrompt()
    let cuts = 0
    await call('ptt', {} as never)
    setSpeechStartHandler(() => void cuts++)
    dict('begin')
    dict('end', { final: '   ' })
    dict('begin')
    dict('update', { committed: 'ruido' })
    dict('cancel')
    dict('begin')
    expect(cuts).toBe(3)
    expect(getCommandQueue().length).toBe(0)
    expect(voiceLineView(getVoiceLive(), 0).kind).toBe('ptt-take')
    dict('cancel')
    expect(voiceLineView(getVoiceLive(), 0).kind).toBe('ptt-idle')
  })

  test('on ↔ ptt: cambiar de modo reinicia el hijo con el lock y quita el fichero de sesión', async () => {
    const file = tmpRuntime()
    mountPrompt()
    fakeVoice() // pisa XDG_RUNTIME_DIR con otro directorio: el fichero de sesión de ptt va a ese
    const ctx = {} as never
    const v = async (a: string) => ((await call(a, ctx)) as { value: string }).value
    expect(await v('ptt')).toContain('modo ptt')
    const sessionFile = join(process.env.XDG_RUNTIME_DIR!, 'voz-ptt-sesion.json')
    expect(existsSync(sessionFile)).toBe(true)
    expect(await v('on')).toContain('Cambio a escucha continua')
    expect(voiceListenStatus()).toMatchObject({ running: true, mode: 'on', lockHeld: true })
    expect(existsSync(sessionFile)).toBe(false)
    await until(() => voiceListenStatus().ready)
    expect(await v('ptt')).toContain('Cambio a modo ptt')
    expect(voiceListenStatus()).toMatchObject({ mode: 'ptt', pid: null, lockHeld: false })
    expect(existsSync(sessionFile)).toBe(true)
    expect(existsSync(join(process.env.XDG_RUNTIME_DIR!, 'fnharness-voice.lock'))).toBe(false)
    void file
  })

  test('FNHARNESS_DICTATION=0: ptt no se enciende', async () => {
    tmpRuntime()
    const prev = process.env.FNHARNESS_DICTATION
    process.env.FNHARNESS_DICTATION = '0'
    try {
      expect(((await call('ptt', {} as never)) as { value: string }).value).toContain('FNHARNESS_DICTATION=0')
      expect(voiceListenStatus().running).toBe(false)
    } finally {
      if (prev === undefined) delete process.env.FNHARNESS_DICTATION
      else process.env.FNHARNESS_DICTATION = prev
    }
  })

  test('SessionConfig voiceListen=ptt: pide confirmación y se aplica', async () => {
    tmpRuntime()
    mountPrompt()
    let st = getDefaultAppState()
    const host: SessionConfigHost = { getAppState: () => st, setAppState: f => void (st = f(st)) }
    const deps = { logPath: '/dev/null/nope' }
    const pending = await applySessionConfig({ op: 'voiceListen', value: 'ptt', origin: 'socket', confirmed: false }, host, deps)
    expect(pending).toMatchObject({ ok: true, applied: false, needsConfirm: true })
    const on = await applySessionConfig({ op: 'voiceListen', value: 'PTT', origin: 'tool', confirmed: true }, host, deps)
    expect(on).toMatchObject({ ok: true, applied: true, to: 'ptt' })
    expect(voiceListenStatus().mode).toBe('ptt')
    expect(readSessionConfig(host.getAppState()).voiceListen).toBe('ptt')
  })
})

import { afterEach, describe, expect, test } from 'bun:test'
import {
  CHATI_START_TIMEOUT_MS,
  CHATI_STOP_TIMEOUT_MS,
  chatiStart,
  chatiStop,
  getChatiBaseUrl,
} from './chatiDictado.js'
import { getVoiceBackend, isLocalVoiceBackend } from '../voice/voiceBackend.js'

type Call = { url: string; init: RequestInit }

function mockFetch(
  handler: (call: Call) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const call = { url, init }
    calls.push(call)
    return handler(call)
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  })

describe('selección de backend de voz', () => {
  const saved = { ...process.env }
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
  })
  test('chati por defecto', () => {
    delete process.env.FNHARNESS_VOICE_BACKEND
    delete process.env.EMBERH_VOICE_BACKEND
    expect(getVoiceBackend()).toBe('chati')
    expect(isLocalVoiceBackend()).toBe(true)
  })
  test('FNHARNESS_VOICE_BACKEND=vozlab vuelve al anterior', () => {
    delete process.env.EMBERH_VOICE_BACKEND
    process.env.FNHARNESS_VOICE_BACKEND = 'vozlab'
    expect(getVoiceBackend()).toBe('vozlab')
    expect(isLocalVoiceBackend()).toBe(true)
  })
  test('el alias antiguo EMBERH_VOICE_BACKEND sigue valiendo y FNHARNESS manda', () => {
    process.env.EMBERH_VOICE_BACKEND = 'vozlab'
    delete process.env.FNHARNESS_VOICE_BACKEND
    expect(getVoiceBackend()).toBe('vozlab')
    process.env.FNHARNESS_VOICE_BACKEND = 'anthropic'
    expect(getVoiceBackend()).toBe('anthropic')
    expect(isLocalVoiceBackend()).toBe(false)
  })
  test('un valor desconocido cae en chati', () => {
    process.env.FNHARNESS_VOICE_BACKEND = 'otra-cosa'
    expect(getVoiceBackend()).toBe('chati')
  })
})

describe('getChatiBaseUrl', () => {
  const saved = process.env.CHATI_PORT
  afterEach(() => {
    if (saved === undefined) delete process.env.CHATI_PORT
    else process.env.CHATI_PORT = saved
  })
  test('puerto 8790 por defecto y CHATI_PORT lo cambia', () => {
    delete process.env.CHATI_PORT
    expect(getChatiBaseUrl()).toBe('http://127.0.0.1:8790')
    process.env.CHATI_PORT = '9001'
    expect(getChatiBaseUrl()).toBe('http://127.0.0.1:9001')
    process.env.CHATI_PORT = 'xx'
    expect(getChatiBaseUrl()).toBe('http://127.0.0.1:8790')
  })
})

describe('chatiStart', () => {
  test('envía emberh_pid por POST y devuelve ok', async () => {
    delete process.env.CHATI_PORT
    const { fetchImpl, calls } = mockFetch(() => json({ ok: true }))
    expect(await chatiStart(4242, fetchImpl)).toEqual({ ok: true })
    expect(calls[0]!.url).toBe('http://127.0.0.1:8790/v1/dictado/start')
    expect(calls[0]!.init.method).toBe('POST')
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ emberh_pid: 4242 })
    expect(calls[0]!.init.signal).toBeDefined()
  })
  test('ocupado se devuelve como error', async () => {
    const { fetchImpl } = mockFetch(() => json({ ok: false, error: 'ocupado' }))
    expect(await chatiStart(1, fetchImpl)).toEqual({ ok: false, error: 'ocupado' })
  })
  test('conexión rechazada no lanza', async () => {
    const { fetchImpl } = mockFetch(() => {
      throw new Error('ConnectionRefused')
    })
    const r = await chatiStart(1, fetchImpl)
    expect(r.ok).toBe(false)
  })
  test('respuesta que no es JSON es un fallo', async () => {
    const { fetchImpl } = mockFetch(() => new Response('<html>', { status: 502 }))
    const r = await chatiStart(1, fetchImpl)
    expect(r.ok).toBe(false)
  })
  test('aborta por timeout', async () => {
    const fetchImpl = ((_url: string, init: RequestInit) =>
      new Promise((_res, rej) => {
        init.signal!.addEventListener('abort', () => rej(new Error('abortado')))
      })) as unknown as typeof fetch
    const t0 = Date.now()
    const r = await chatiStart(1, fetchImpl)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('timeout')
    expect(Date.now() - t0).toBeGreaterThanOrEqual(CHATI_START_TIMEOUT_MS - 50)
    expect(Date.now() - t0).toBeLessThan(CHATI_START_TIMEOUT_MS + 1000)
  })
})

describe('chatiStop', () => {
  test('devuelve texto, mic y stt_ms', async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      json({ ok: true, text: 'hola mundo', mic: 'usb-1', stt_ms: 812 }),
    )
    expect(await chatiStop(fetchImpl)).toEqual({
      ok: true,
      text: 'hola mundo',
      mic: 'usb-1',
      sttMs: 812,
    })
    expect(calls[0]!.url).toBe('http://127.0.0.1:8790/v1/dictado/stop')
    expect(calls[0]!.init.method).toBe('POST')
  })
  test('ok sin texto da cadena vacía', async () => {
    const { fetchImpl } = mockFetch(() => json({ ok: true }))
    expect(await chatiStop(fetchImpl)).toEqual({
      ok: true,
      text: '',
      mic: undefined,
      sttMs: undefined,
    })
  })
  test('ok:false propaga el error y el fallo de red no lanza', async () => {
    expect(
      await chatiStop(mockFetch(() => json({ ok: false, error: 'sin grabación' })).fetchImpl),
    ).toEqual({ ok: false, error: 'sin grabación' })
    const r = await chatiStop(
      mockFetch(() => {
        throw new Error('boom')
      }).fetchImpl,
    )
    expect(r.ok).toBe(false)
  })
  test('el timeout de stop es de 40 s', () => {
    expect(CHATI_STOP_TIMEOUT_MS).toBe(40_000)
  })
})

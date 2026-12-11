import { afterEach, describe, expect, test } from 'bun:test'
import {
  connectVozLabStream,
  createTurnSegmenter,
  FRAME_BYTES,
  frameDbfs,
  mapServerMessage,
  type SegmentAction,
} from './vozLabSTT.js'
import {
  getVoiceBackend,
  getVozLabHotwords,
  getVozLabSttModel,
  getVozLabSttUrl,
  resolveVozLabLanguage,
} from '../voice/voiceBackend.js'
import { extractPcm } from './voicePcmFileSource.js'

/** `ms` milisegundos de PCM16 mono 16 kHz: un tono (voz) o silencio digital. */
function pcm(ms: number, kind: 'tone' | 'silence'): Buffer {
  const n = Math.round((ms / 1000) * 16000)
  const b = Buffer.alloc(n * 2)
  if (kind === 'tone') for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin(i * 0.2)), i * 2)
  return b
}

const audioBytes = (acts: SegmentAction[]) =>
  acts.reduce((n, a) => n + (a.kind === 'audio' ? a.data.length : 0), 0)
const ends = (acts: SegmentAction[]) => acts.filter(a => a.kind === 'end').length

describe('frameDbfs', () => {
  test('silencio digital es -Infinity y un tono fuerte está cerca de -12 dBFS', () => {
    expect(frameDbfs(Buffer.alloc(FRAME_BYTES))).toBe(-Infinity)
    const db = frameDbfs(pcm(32, 'tone'))
    expect(db).toBeGreaterThan(-16)
    expect(db).toBeLessThan(-10)
  })
})

describe('createTurnSegmenter', () => {
  test('el primer turno está abierto desde el principio: el silencio inicial también se envía', () => {
    const seg = createTurnSegmenter()
    const acts = seg.push(pcm(320, 'silence'))
    expect(ends(acts)).toBe(0)
    expect(audioBytes(acts)).toBe(Math.floor(pcm(320, 'silence').length / FRAME_BYTES) * FRAME_BYTES)
  })

  test('cierra el turno tras voz suficiente seguida de un silencio largo', () => {
    const seg = createTurnSegmenter({ silenceMs: 700, minSpeechMs: 400 })
    expect(ends(seg.push(pcm(1000, 'tone')))).toBe(0)
    const acts = seg.push(pcm(1000, 'silence'))
    expect(ends(acts)).toBe(1)
    // El audio enviado se corta justo en el cierre: no se manda todo el silencio.
    expect(audioBytes(acts)).toBeLessThan(pcm(1000, 'silence').length)
    expect(seg.hasOpenAudio()).toBe(false)
  })

  test('un silencio sin voz suficiente antes no cierra nada', () => {
    const seg = createTurnSegmenter({ minSpeechMs: 400 })
    seg.push(pcm(160, 'tone'))
    expect(ends(seg.push(pcm(2000, 'silence')))).toBe(0)
    expect(seg.hasOpenAudio()).toBe(true)
  })

  test('tras cerrar, el silencio no se envía y la voz nueva abre turno con preroll', () => {
    const seg = createTurnSegmenter({ silenceMs: 700, prerollMs: 192 })
    seg.push(pcm(1000, 'tone'))
    seg.push(pcm(1000, 'silence'))
    expect(audioBytes(seg.push(pcm(3000, 'silence')))).toBe(0)
    const acts = seg.push(pcm(320, 'tone'))
    expect(ends(acts)).toBe(0)
    // 6 tramas de preroll + las 10 de voz.
    expect(audioBytes(acts)).toBe(6 * FRAME_BYTES + pcm(320, 'tone').length)
    expect(seg.hasOpenAudio()).toBe(true)
  })

  test('un turno que llega al máximo se corta aunque no haya pausa', () => {
    const seg = createTurnSegmenter({ maxTurnMs: 2000 })
    expect(ends(seg.push(pcm(3000, 'tone')))).toBe(1)
  })

  test('acepta trozos que no son múltiplo de trama y conserva el resto', () => {
    const seg = createTurnSegmenter()
    const tone = pcm(320, 'tone')
    const a = seg.push(tone.subarray(0, 1500))
    const b = seg.push(tone.subarray(1500))
    expect(audioBytes(a) + audioBytes(b)).toBe(Math.floor(tone.length / FRAME_BYTES) * FRAME_BYTES)
    expect(audioBytes(seg.drain())).toBe(tone.length % FRAME_BYTES)
  })
})

describe('mapServerMessage', () => {
  test('un parcial del turno abierto es interim; el de un turno cerrado se descarta', () => {
    expect(mapServerMessage({ type: 'partial', turn: 2, text: ' hola que ' }, 2)).toEqual({ text: 'hola que', isFinal: false })
    expect(mapServerMessage({ type: 'partial', turn: 1, text: 'hola' }, 2)).toBeNull()
    expect(mapServerMessage({ type: 'partial', turn: 2, text: '  ' }, 2)).toBeNull()
  })
  test('un final es texto definitivo; uno vacío no emite nada', () => {
    expect(mapServerMessage({ type: 'final', turn: 1, text: 'Hola, qué tal.' }, 3)).toEqual({ text: 'Hola, qué tal.', isFinal: true })
    expect(mapServerMessage({ type: 'final', turn: 1, text: '' }, 3)).toBeNull()
    expect(mapServerMessage({ type: 'otro' }, 1)).toBeNull()
  })
})

describe('voiceBackend', () => {
  const saved = { ...process.env }
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
  })
  test('voz_lab como respaldo, con URL, modelo e idioma de siempre', () => {
    delete process.env.EMBERH_VOICE_BACKEND
    delete process.env.FNHARNESS_VOICE_BACKEND
    delete process.env.EMBERH_VOICE_STT_WS
    delete process.env.EMBERH_VOICE_STT_MODEL
    delete process.env.EMBERH_VOICE_LANGUAGE
    delete process.env.EMBERH_VOICE_HOTWORDS
    expect(getVoiceBackend()).toBe('chati')
    expect(getVozLabSttUrl()).toBe('ws://127.0.0.1:8772/v1/stt')
    expect(getVozLabSttModel()).toBe('whisper_turbo')
    expect(resolveVozLabLanguage(undefined, 'en')).toBe('es')
    expect(resolveVozLabLanguage('french', 'fr')).toBe('fr')
    expect(getVozLabHotwords()).toBeUndefined()
  })
  test('las variables de entorno lo cambian', () => {
    delete process.env.FNHARNESS_VOICE_BACKEND
    process.env.EMBERH_VOICE_BACKEND = 'anthropic'
    process.env.EMBERH_VOICE_STT_WS = 'ws://x:1/v1/stt'
    process.env.EMBERH_VOICE_STT_MODEL = 'parakeet'
    process.env.EMBERH_VOICE_LANGUAGE = 'en'
    process.env.EMBERH_VOICE_HOTWORDS = 'Laya, voz_lab'
    expect(getVoiceBackend()).toBe('anthropic')
    expect(getVozLabSttUrl()).toBe('ws://x:1/v1/stt')
    expect(getVozLabSttModel()).toBe('parakeet')
    expect(resolveVozLabLanguage(undefined, 'es')).toBe('en')
    expect(getVozLabHotwords()).toBe('Laya, voz_lab')
  })
})

describe('extractPcm', () => {
  test('saca el chunk data de un WAV y deja el PCM crudo tal cual', () => {
    const data = pcm(64, 'tone')
    const hdr = Buffer.alloc(44)
    hdr.write('RIFF', 0, 'ascii')
    hdr.writeUInt32LE(36 + data.length, 4)
    hdr.write('WAVEfmt ', 8, 'ascii')
    hdr.writeUInt32LE(16, 16)
    hdr.write('data', 36, 'ascii')
    hdr.writeUInt32LE(data.length, 40)
    expect(extractPcm(Buffer.concat([hdr, data])).equals(data)).toBe(true)
    expect(extractPcm(data).equals(data)).toBe(true)
  })
})

/** Servidor falso con el protocolo de voz_lab: eco de parciales y un final por cada `end`. */
function fakeVozLab(opts: { onMessage?: (m: string | Buffer) => void } = {}) {
  const received: Array<string | { bytes: number }> = []
  let turn = 1
  let audioInTurn = 0
  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      return srv.upgrade(req) ? undefined : new Response('no', { status: 400 })
    },
    websocket: {
      message(ws, m) {
        opts.onMessage?.(m as string | Buffer)
        if (typeof m === 'string') {
          received.push(m)
          const j = JSON.parse(m)
          if (j.type === 'end') {
            ws.send(JSON.stringify({ type: 'final', turn, text: `Turno ${turn} final.` }))
            turn++
            audioInTurn = 0
          }
        } else {
          received.push({ bytes: m.byteLength })
          audioInTurn += m.byteLength
          ws.send(JSON.stringify({ type: 'partial', turn, text: `parcial ${turn} ${audioInTurn}` }))
        }
      },
    },
  })
  return { server, received, url: `ws://127.0.0.1:${server.port}/v1/stt` }
}

describe('connectVozLabStream con servidor falso', () => {
  const saved = process.env.EMBERH_VOICE_STT_WS
  afterEach(() => {
    if (saved === undefined) delete process.env.EMBERH_VOICE_STT_WS
    else process.env.EMBERH_VOICE_STT_WS = saved
  })

  test('manda la config, el audio y el end; parciales → interim y final → definitivo', async () => {
    const fake = fakeVozLab()
    process.env.EMBERH_VOICE_STT_WS = fake.url
    const events: Array<[string, boolean]> = []
    const errors: string[] = []
    const conn = await new Promise<Awaited<ReturnType<typeof connectVozLabStream>>>(resolve => {
      void connectVozLabStream(
        {
          onTranscript: (t, f) => events.push([t, f]),
          onError: e => errors.push(e),
          onClose: () => {},
          onReady: c => resolve(c),
        },
        { language: 'es' },
      )
    })
    expect(conn).not.toBeNull()
    expect(conn!.isConnected()).toBe(true)
    conn!.send(pcm(320, 'tone'))
    await new Promise(r => setTimeout(r, 100))
    const source = await conn!.finalize()
    expect(source).toBe('post_closestream_endpoint')
    conn!.close()
    fake.server.stop(true)
    const cfg = JSON.parse(fake.received[0] as string)
    expect(cfg).toMatchObject({ type: 'config', language: 'es', model: 'whisper_turbo' })
    expect(cfg).not.toHaveProperty('hotwords')
    expect(fake.received.some(m => typeof m !== 'string' && m.bytes === 10 * FRAME_BYTES)).toBe(true)
    expect(fake.received.filter(m => m === '{"type":"end"}').length).toBe(1)
    expect(events.some(([t, f]) => !f && t.startsWith('parcial 1'))).toBe(true)
    expect(events.filter(([, f]) => f)).toEqual([['Turno 1 final.', true]])
    expect(errors).toEqual([])
  })

  test('un silencio largo tras hablar cierra el turno y el siguiente llega como segundo final', async () => {
    const fake = fakeVozLab()
    process.env.EMBERH_VOICE_STT_WS = fake.url
    const finals: string[] = []
    const conn = await new Promise<Awaited<ReturnType<typeof connectVozLabStream>>>(resolve => {
      void connectVozLabStream(
        { onTranscript: (t, f) => f && finals.push(t), onError: () => {}, onClose: () => {}, onReady: c => resolve(c) },
        { language: 'es' },
      )
    })
    conn!.send(pcm(1000, 'tone'))
    conn!.send(pcm(1000, 'silence'))
    conn!.send(pcm(1000, 'tone'))
    await new Promise(r => setTimeout(r, 100))
    await conn!.finalize()
    conn!.close()
    fake.server.stop(true)
    expect(finals).toEqual(['Turno 1 final.', 'Turno 2 final.'])
  })

  test('hotwords por variable de entorno viajan en la config', async () => {
    const fake = fakeVozLab()
    process.env.EMBERH_VOICE_STT_WS = fake.url
    process.env.EMBERH_VOICE_HOTWORDS = 'Laya'
    try {
      const conn = await new Promise<Awaited<ReturnType<typeof connectVozLabStream>>>(resolve => {
        void connectVozLabStream(
          { onTranscript: () => {}, onError: () => {}, onClose: () => {}, onReady: c => resolve(c) },
          {},
        )
      })
      await new Promise(r => setTimeout(r, 50))
      conn!.close()
      fake.server.stop(true)
      expect(JSON.parse(fake.received[0] as string)).toMatchObject({ hotwords: 'Laya' })
    } finally {
      delete process.env.EMBERH_VOICE_HOTWORDS
    }
  })

  test('si voz_lab no responde, onError fatal con un mensaje claro y sin lanzar', async () => {
    process.env.EMBERH_VOICE_STT_WS = 'ws://127.0.0.1:1/v1/stt'
    const errors: Array<[string, boolean | undefined]> = []
    await new Promise<void>(resolve => {
      void connectVozLabStream(
        {
          onTranscript: () => {},
          onError: (e, o) => {
            errors.push([e, o?.fatal])
            resolve()
          },
          onClose: () => {},
          onReady: () => {},
        },
        { language: 'es' },
      )
    })
    expect(errors.length).toBe(1)
    expect(errors[0]![0]).toContain('voz_lab no responde')
    expect(errors[0]![0]).toContain('ws://127.0.0.1:1/v1/stt')
    expect(errors[0]![1]).toBe(true)
  })
})

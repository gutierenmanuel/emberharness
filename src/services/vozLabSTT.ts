// Cliente de STT en vivo de voz_lab para el dictado por voz (mantener Espacio).
//
// Sustituye al voice_stream de Anthropic con la misma interfaz
// (`connectVoiceStream` → `VoiceStreamConnection`), de modo que useVoice.ts no
// cambia de flujo: solo el transporte. Protocolo del servidor
// (apps/voz_lab/ws.py, `ws://host:8772/v1/stt`):
//
//   cliente → {"type":"config","language","model","partial_ms","hotwords"?}
//   cliente → binario PCM16 little-endian mono 16 kHz
//   cliente → {"type":"end"}   cierra el turno; el servidor lo transcribe y numera el siguiente
//   servidor → {"type":"partial","turn","text"}   el texto ENTERO del turno hasta ahora
//   servidor → {"type":"final","turn","text"}     texto definitivo de un turno cerrado
//
// Whisper re-transcribe todo el turno en cada parcial, así que un dictado largo
// en un solo turno se vuelve lento. El cliente corta turnos por silencio con un
// detector de energía (`createTurnSegmenter`), como hace el cliente de
// referencia en Python (python/functions/infra/stream_stt_ws.py), y cada final
// llega a useVoice como un trozo definitivo (`isFinal = true`).

import WebSocket from 'ws'
import {
  getVozLabHotwords,
  getVozLabSttModel,
  getVozLabSttUrl,
} from '../voice/voiceBackend.js'
import { logForDebugging } from '../utils/debug.js'
import type {
  FinalizeSource,
  VoiceStreamCallbacks,
  VoiceStreamConnection,
} from './voiceStreamSTT.js'

// ─── Segmentación por silencio (pura) ─────────────────────────────────

/** 512 muestras de 16 kHz = 32 ms. */
export const FRAME_BYTES = 1024
const FRAME_MS = 32

export type SegmenterOptions = {
  /** Silencio seguido tras voz que cierra el turno. */
  silenceMs?: number
  /** Voz mínima acumulada en el turno para que un silencio lo pueda cerrar. */
  minSpeechMs?: number
  /** Duración máxima de un turno aunque no haya pausa. */
  maxTurnMs?: number
  /** Audio previo al primer instante de voz de un turno nuevo. */
  prerollMs?: number
  /** Nivel (dBFS, RMS) por encima del cual una trama cuenta como voz. */
  thresholdDbfs?: number
}

export type SegmentAction =
  | { kind: 'audio'; data: Buffer }
  | { kind: 'end' }

/** Nivel RMS de una trama PCM16 en dBFS (-Infinity si es silencio digital). */
export function frameDbfs(frame: Buffer): number {
  const n = frame.length >> 1
  if (n === 0) return -Infinity
  let sum = 0
  for (let i = 0; i + 1 < frame.length; i += 2) {
    const s = ((frame[i]! | (frame[i + 1]! << 8)) << 16) >> 16
    sum += s * s
  }
  const rms = Math.sqrt(sum / n)
  return rms === 0 ? -Infinity : 20 * Math.log10(rms / 32768)
}

/**
 * Decide qué audio se envía y cuándo se cierra un turno. El primer turno está
 * abierto desde el principio (haya voz o no); tras cerrarlo, el silencio no se
 * envía hasta que vuelve la voz, con un poco de audio previo. Una sola
 * instancia por grabación; no sabe nada del WebSocket.
 */
export function createTurnSegmenter(opts: SegmenterOptions = {}) {
  const silenceMs = opts.silenceMs ?? 700
  const minSpeechMs = opts.minSpeechMs ?? 400
  const maxTurnMs = opts.maxTurnMs ?? 15_000
  const prerollFrames = Math.max(0, Math.round((opts.prerollMs ?? 200) / FRAME_MS))
  const threshold = opts.thresholdDbfs ?? -48

  let rest: Buffer = Buffer.alloc(0)
  let open = true
  let hasAudio = false
  let speechMs = 0
  let silentMs = 0
  let turnMs = 0
  let preroll: Buffer[] = []

  function resetTurn(): void {
    speechMs = 0
    silentMs = 0
    turnMs = 0
    hasAudio = false
  }

  return {
    /** Hay un turno abierto con audio enviado (al terminar hay que cerrarlo con `end`). */
    hasOpenAudio: () => open && hasAudio,
    push(chunk: Buffer): SegmentAction[] {
      const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk
      const actions: SegmentAction[] = []
      const emit = (data: Buffer): void => {
        const last = actions[actions.length - 1]
        if (last && last.kind === 'audio') last.data = Buffer.concat([last.data, data])
        else actions.push({ kind: 'audio', data })
      }
      let off = 0
      for (; off + FRAME_BYTES <= buf.length; off += FRAME_BYTES) {
        const frame = buf.subarray(off, off + FRAME_BYTES)
        const loud = frameDbfs(frame) > threshold
        if (open) {
          emit(frame)
          hasAudio = true
          turnMs += FRAME_MS
          if (loud) {
            speechMs += FRAME_MS
            silentMs = 0
          } else if (speechMs >= minSpeechMs) {
            silentMs += FRAME_MS
          }
          if ((speechMs >= minSpeechMs && silentMs >= silenceMs) || turnMs >= maxTurnMs) {
            actions.push({ kind: 'end' })
            open = false
            resetTurn()
            preroll = []
          }
        } else if (loud) {
          open = true
          for (const p of preroll) emit(p)
          preroll = []
          emit(frame)
          hasAudio = true
          turnMs = FRAME_MS * (1 + prerollFrames)
          speechMs = FRAME_MS
        } else {
          preroll.push(frame)
          if (preroll.length > prerollFrames) preroll.shift()
        }
      }
      rest = buf.subarray(off)
      return actions
    },
    /** Audio parcial pendiente (menos de una trama) al terminar la grabación. */
    drain(): SegmentAction[] {
      if (!open || rest.length === 0) return []
      const data = rest
      rest = Buffer.alloc(0)
      hasAudio = true
      return [{ kind: 'audio', data }]
    },
  }
}

// ─── Mapeo de mensajes del servidor (puro) ────────────────────────────

export type ServerMessage = { type?: string; turn?: number; text?: string; error?: string }

export type TranscriptEvent = { text: string; isFinal: boolean }

/**
 * Traduce un mensaje de voz_lab a lo que espera useVoice: un parcial del turno
 * abierto es un interim (gris); el final de un turno, un trozo definitivo.
 * Los parciales de turnos ya cerrados se descartan: su final los sustituye.
 */
export function mapServerMessage(msg: ServerMessage, currentTurn: number): TranscriptEvent | null {
  const text = typeof msg.text === 'string' ? msg.text.trim() : ''
  if (msg.type === 'partial') {
    if (msg.turn !== currentTurn || !text) return null
    return { text, isFinal: false }
  }
  if (msg.type === 'final') {
    return text ? { text, isFinal: true } : null
  }
  return null
}

// ─── Conexión ─────────────────────────────────────────────────────────

export const VOZLAB_FINALIZE_TIMEOUT_MS = 10_000
const PARTIAL_MS = 250

export async function connectVozLabStream(
  callbacks: VoiceStreamCallbacks,
  options?: { language?: string; keyterms?: string[] },
): Promise<VoiceStreamConnection | null> {
  const url = getVozLabSttUrl()
  const language = options?.language ?? 'es'
  const model = getVozLabSttModel()
  const hotwords = getVozLabHotwords()
  const seg = createTurnSegmenter()

  const ws = new WebSocket(url)
  let connected = false
  let finalizing = false
  let closed = false
  let errored = false
  // Turno que el servidor tiene abierto (empieza en 1; sube con cada `end`).
  let currentTurn = 1
  let endsSent = 0
  let finalsSeen = 0
  // Último interim del turno abierto, para reponerlo tras un final que llega con otro turno ya en curso.
  let lastInterim = ''
  let resolveFinalize: ((s: FinalizeSource) => void) | null = null
  let finalizeTimer: ReturnType<typeof setTimeout> | null = null

  const fail = (message: string): void => {
    if (errored || finalizing) return
    errored = true
    callbacks.onError(`voz_lab no responde (${url}): ${message}`, { fatal: true })
  }

  const sendEnd = (): void => {
    if (ws.readyState !== WebSocket.OPEN) return
    ws.send('{"type":"end"}')
    endsSent++
    currentTurn++
    lastInterim = ''
  }

  const runActions = (actions: ReturnType<typeof seg.push>): void => {
    for (const a of actions) {
      if (ws.readyState !== WebSocket.OPEN) return
      if (a.kind === 'audio') ws.send(Buffer.from(a.data))
      else sendEnd()
    }
  }

  const maybeResolve = (): void => {
    if (resolveFinalize && finalsSeen >= endsSent) resolveFinalize('post_closestream_endpoint')
  }

  const connection: VoiceStreamConnection = {
    send(audioChunk: Buffer): void {
      if (finalizing || closed || ws.readyState !== WebSocket.OPEN) return
      runActions(seg.push(audioChunk))
    },
    finalize(): Promise<FinalizeSource> {
      if (finalizing || closed) return Promise.resolve('ws_already_closed')
      finalizing = true
      return new Promise<FinalizeSource>(resolve => {
        resolveFinalize = (source: FinalizeSource) => {
          if (finalizeTimer) clearTimeout(finalizeTimer)
          resolveFinalize = null
          resolve(source)
        }
        finalizeTimer = setTimeout(() => resolveFinalize?.('safety_timeout'), VOZLAB_FINALIZE_TIMEOUT_MS)
        if (ws.readyState !== WebSocket.OPEN) {
          resolveFinalize('ws_already_closed')
          return
        }
        // Aplaza al siguiente turno del bucle de eventos: los fragmentos de audio que la
        // captura ya tenía en cola deben llegar antes que el `end`.
        setTimeout(() => {
          if (ws.readyState !== WebSocket.OPEN) {
            resolveFinalize?.('ws_already_closed')
            return
          }
          runActions(seg.drain())
          if (seg.hasOpenAudio()) sendEnd()
          maybeResolve()
        }, 0)
      })
    },
    close(): void {
      closed = true
      connected = false
      if (finalizeTimer) clearTimeout(finalizeTimer)
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close()
    },
    isConnected(): boolean {
      return connected && ws.readyState === WebSocket.OPEN
    },
  }

  ws.on('open', () => {
    connected = true
    const config: Record<string, unknown> = { type: 'config', language, model, partial_ms: PARTIAL_MS }
    if (hotwords !== undefined) config.hotwords = hotwords
    ws.send(JSON.stringify(config))
    logForDebugging(`[voz_lab] conectado a ${url} (modelo ${model}, idioma ${language})`)
    callbacks.onReady(connection)
  })

  ws.on('message', (raw: Buffer | string) => {
    if (typeof raw !== 'string' && !Buffer.isBuffer(raw)) return
    let msg: ServerMessage
    try {
      msg = JSON.parse(raw.toString()) as ServerMessage
    } catch {
      return
    }
    if (msg.type === 'error') {
      fail(String(msg.error ?? msg.text ?? 'error del servidor'))
      return
    }
    const ev = mapServerMessage(msg, currentTurn)
    if (msg.type === 'final') {
      finalsSeen++
      if (ev) {
        callbacks.onTranscript(ev.text, true)
        // useVoice sustituye la vista previa por lo acumulado al llegar un final: se repone el interim vivo.
        if (lastInterim) callbacks.onTranscript(lastInterim, false)
      }
      maybeResolve()
      return
    }
    if (ev) {
      lastInterim = ev.text
      callbacks.onTranscript(ev.text, false)
    }
  })

  ws.on('error', (err: Error) => {
    logForDebugging(`[voz_lab] error de WebSocket: ${err.message}`)
    fail(err.message)
  })

  ws.on('close', (code: number, reason: Buffer) => {
    logForDebugging(`[voz_lab] WebSocket cerrado: code=${String(code)} ${reason?.toString() ?? ''}`)
    const wasConnected = connected
    connected = false
    if (finalizeTimer) clearTimeout(finalizeTimer)
    resolveFinalize?.('ws_close')
    if (!finalizing && !closed && !errored && wasConnected && code !== 1000 && code !== 1005) {
      fail(`conexión cerrada (código ${String(code)})`)
    }
    callbacks.onClose()
  })

  return connection
}

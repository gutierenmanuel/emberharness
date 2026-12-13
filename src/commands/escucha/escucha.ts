import type { LocalCommandCall } from '../../types/command.js'
import {
  applyVoiceListenMode,
  stopVoiceListen,
  voiceListenStatus,
  type VoiceListenMode,
  type VoiceModeResult,
  type VoiceStatus,
} from '../../utils/voiceListenRuntime.js'

const USAGE = 'Uso: /escucha on | ptt | off | estado'

export type EscuchaAction = 'on' | 'ptt' | 'off' | 'estado'

/** Pure: arguments → action, or null when they make no sense. */
export function parseEscuchaArgs(args: string): EscuchaAction | null {
  const a = args.trim().toLowerCase()
  if (a === '') return 'estado'
  if (['on', 'si', 'sí', 'activar', 'encender'].includes(a)) return 'on'
  if (['ptt', 'pulsar', 'pulsar para hablar', 'push-to-talk', 'push to talk'].includes(a)) return 'ptt'
  if (['off', 'no', 'desactivar', 'apagar'].includes(a)) return 'off'
  if (['estado', 'status', 'state'].includes(a)) return 'estado'
  return null
}

function hhmmss(at: number): string {
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** Pure: one line with the state. Of the last utterance only the mic and the time, never the text. */
export function formatEstado(s: VoiceStatus): string {
  if (!s.running) return 'Escucha: apagada'
  if (s.mode === 'ptt') {
    const last = s.lastMic !== null && s.lastAt !== null ? `última frase a las ${hhmmss(s.lastAt)}` : 'sin frases todavía'
    return `Escucha: modo ptt (pulsar para hablar: F9 o toque en el Omi) · frases: ${s.utterances} · ${last}`
  }
  const state = s.speaking ? 'hablando' : s.ready ? 'escuchando' : 'arrancando el micrófono'
  const last = s.lastMic !== null && s.lastAt !== null ? `última frase: ${s.lastMic} a las ${hhmmss(s.lastAt)}` : 'sin frases todavía'
  const restarts = s.restarts > 0 ? ` · reinicios del hijo: ${s.restarts}` : ''
  const focus = s.focus && s.focus.target !== 'self' ? ` · voz enfocada a ${s.focus.label || s.focus.target}` : ''
  const routed = s.routed > 0 ? ` (enviadas: ${s.routed})` : ''
  const glued = s.glued > 0 ? ` · pegadas a la anterior: ${s.glued}` : ''
  return `Escucha: ${state} · frases: ${s.utterances} · ${last}${restarts}${glued}${focus}${routed}`
}

const STARTED: Record<VoiceListenMode, string> = {
  on: 'Escucha encendida: lo que digas llegará como mensaje tuyo.',
  ptt: 'Escucha en modo ptt (pulsar para hablar): la sesión no oye nada hasta que dictes con F9 (o un toque en el Omi); al terminar la toma el dictado se envía solo y la respuesta se dice en voz alta.',
}

/** Pure: what to tell the person after asking for `mode`. */
export function describeStart(r: VoiceModeResult, mode: VoiceListenMode = 'on'): string {
  switch (r.kind) {
    case 'started':
      return STARTED[mode]
    case 'switched':
      return mode === 'ptt'
        ? `Cambio a modo ptt (antes: escucha continua): el micrófono de casa queda apagado en esta sesión. ${STARTED.ptt}`
        : `Cambio a escucha continua (antes: ptt): ${STARTED.on}`
    case 'same':
      return mode === 'ptt' ? 'La escucha ya estaba en modo ptt.' : 'La escucha ya estaba encendida.'
    case 'failed':
      switch (r.reason) {
        case 'locked':
          return 'No se enciende: otra sesión ya está escuchando (lock tomado). Apágala allí con /escucha off.'
        case 'empty_cmd':
          return 'No se enciende: FNHARNESS_VOICE_CMD está vacío.'
        case 'no_dictation':
          return 'No se enciende el modo ptt: el dictado externo está desactivado (FNHARNESS_DICTATION=0) y es lo único que oye este modo.'
      }
  }
}

export const call: LocalCommandCall = async args => {
  const action = parseEscuchaArgs(args)
  if (action === null) return { type: 'text', value: USAGE }
  if (action === 'on' || action === 'ptt') return { type: 'text', value: describeStart(applyVoiceListenMode(action), action) }
  if (action === 'off') {
    const was = voiceListenStatus().running
    stopVoiceListen()
    return { type: 'text', value: was ? 'Escucha apagada.' : 'La escucha ya estaba apagada.' }
  }
  return { type: 'text', value: formatEstado(voiceListenStatus()) }
}

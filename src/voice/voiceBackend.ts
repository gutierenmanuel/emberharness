/**
 * Qué servicio transcribe el dictado de voz (/voice, mantener Espacio).
 *
 *  - `chati` (por defecto): Espacio delega en Chati, el servicio de voz local que ya
 *    graba todos los micrófonos y elige el mejor. fnharness no abre el micrófono ni
 *    el WebSocket: avisa a Chati (`/v1/dictado/start` y `/stop`) y el texto llega
 *    por el dictado externo del socket de la sesión. Si Chati no responde, esa
 *    pulsación cae al backend `vozlab`.
 *  - `vozlab`: el STT local de voz_lab por WebSocket
 *    (`ws://127.0.0.1:8772/v1/stt`, Whisper turbo, español), con captura propia del
 *    micrófono. No necesita login ni flags de Anthropic.
 *  - `anthropic`: el voice_stream de claude.ai, que exige OAuth de Anthropic y el
 *    kill-switch de GrowthBook.
 *
 * Se elige con `FNHARNESS_VOICE_BACKEND` (o su alias antiguo `EMBERH_VOICE_BACKEND`).
 */
export type VoiceBackend = 'chati' | 'vozlab' | 'anthropic'

export function getVoiceBackend(): VoiceBackend {
  const v = (
    process.env.FNHARNESS_VOICE_BACKEND ??
    process.env.EMBERH_VOICE_BACKEND ??
    ''
  )
    .trim()
    .toLowerCase()
  if (v === 'anthropic') return 'anthropic'
  if (v === 'vozlab') return 'vozlab'
  return 'chati'
}

/**
 * True cuando el backend no depende de ninguna cuenta de Anthropic (`chati` y
 * `vozlab`): ni OAuth ni kill-switch de GrowthBook. Con `chati` el STT de voz_lab
 * sigue siendo el respaldo de la pulsación cuando Chati no responde.
 */
export function isLocalVoiceBackend(): boolean {
  return getVoiceBackend() !== 'anthropic'
}

export const DEFAULT_VOZLAB_STT_URL = 'ws://127.0.0.1:8772/v1/stt'
export const DEFAULT_VOZLAB_STT_MODEL = 'whisper_turbo'
export const DEFAULT_VOZLAB_LANGUAGE = 'es'

/** URL del WebSocket de STT de voz_lab (`EMBERH_VOICE_STT_WS` la cambia). */
export function getVozLabSttUrl(): string {
  return process.env.EMBERH_VOICE_STT_WS?.trim() || DEFAULT_VOZLAB_STT_URL
}

/** Modelo STT que se pide a voz_lab (`EMBERH_VOICE_STT_MODEL`). */
export function getVozLabSttModel(): string {
  return process.env.EMBERH_VOICE_STT_MODEL?.trim() || DEFAULT_VOZLAB_STT_MODEL
}

/**
 * Idioma del dictado con voz_lab. `EMBERH_VOICE_LANGUAGE` manda; si no, el
 * idioma de los ajustes cuando la persona fijó uno; si no, español.
 */
export function resolveVozLabLanguage(settingsLanguage: string | undefined, normalizedCode: string): string {
  const env = process.env.EMBERH_VOICE_LANGUAGE?.trim()
  if (env) return env
  return settingsLanguage?.trim() ? normalizedCode : DEFAULT_VOZLAB_LANGUAGE
}

/** Vocabulario propio para Whisper (`EMBERH_VOICE_HOTWORDS`, separado por comas); sin él voz_lab usa el de sus ajustes. */
export function getVozLabHotwords(): string | undefined {
  const v = process.env.EMBERH_VOICE_HOTWORDS
  return v === undefined ? undefined : v.trim()
}

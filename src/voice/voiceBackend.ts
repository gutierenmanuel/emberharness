/**
 * Qué servicio transcribe el dictado de voz (/voice, mantener Espacio).
 *
 *  - `vozlab` (por defecto): el STT local de voz_lab por WebSocket
 *    (`ws://127.0.0.1:8772/v1/stt`, Whisper turbo, español). No necesita login ni
 *    flags de Anthropic.
 *  - `anthropic`: el voice_stream de claude.ai, que exige OAuth de Anthropic y el
 *    kill-switch de GrowthBook. Se elige con `EMBERH_VOICE_BACKEND=anthropic`.
 */
export type VoiceBackend = 'vozlab' | 'anthropic'

export function getVoiceBackend(): VoiceBackend {
  const v = (process.env.EMBERH_VOICE_BACKEND ?? '').trim().toLowerCase()
  return v === 'anthropic' ? 'anthropic' : 'vozlab'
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

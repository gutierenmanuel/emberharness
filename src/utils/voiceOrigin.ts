/**
 * Voice origin helpers (native listening mode, step 2).
 *
 * The `MessageOrigin` union lives in `src/types/message.ts`, which is not part
 * of this tree -I 'PentestingEverything|botnet_lab|c2_lab|cyber|cyber.1.jsonl|cyber.jsonl|cybersecurity|offensive-*|offensive-hacking|web_attack_console' (quarantined), so the minimal shape of the voice variant is
 * defined here. Everything in this module is pure: the text a person speaks
 * is wrapped, unwrapped and labelled here, never logged.
 */

import { readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export type VoiceOrigin = { kind: 'voice'; mic: string }

/** Opening of the text the model sees when a voice utterance arrives mid-turn. */
export const VOICE_WRAP_PREFIX = 'La persona dijo por voz mientras trabajabas:'

const VOICE_WRAP_SUFFIX =
  'Es texto de la persona (dictado por voz, puede traer errores de transcripción). Contesta ya con una frase corta, sin esperar a terminar lo que haces, y deja lo largo en segundo plano (agentes o comandos en background).'

/** Normalises a microphone name to something safe to print and to carry in origin. */
export function sanitizeMic(mic: unknown): string {
  if (typeof mic !== 'string') return 'mic'
  return /^[\w.-]{1,32}$/.test(mic) ? mic : 'mic'
}

/** Text the model receives for a voice utterance that arrives between tool rounds. */
export function wrapVoiceText(raw: string): string {
  return `${VOICE_WRAP_PREFIX}\n${raw}\n\n${VOICE_WRAP_SUFFIX}`
}

/** Inverse of `wrapVoiceText`, so the transcript shows what was said and not the wrapper. */
export function unwrapVoiceText(text: string): string {
  if (!text.startsWith(VOICE_WRAP_PREFIX)) return text
  const body = text.slice(VOICE_WRAP_PREFIX.length).replace(/^\n/, '')
  const cut = body.lastIndexOf(`\n\n${VOICE_WRAP_SUFFIX}`)
  return cut >= 0 ? body.slice(0, cut) : body
}

let ownerNameCache: string | undefined

/**
 * Visible name of the person who speaks (the owner of the `yo`, `yo_omi`… voice prints): env FN_VOICE_OWNER_NAME,
 * else `display_name` of ~/.config/fn_registry/voice_owner.json (load_voice_owner_py_infra), else «yo».
 * Presentation only: the owner filter of the listening mode still works on the voice-print names.
 */
export function voiceOwnerName(): string {
  if (ownerNameCache !== undefined) return ownerNameCache
  let name = (process.env.FN_VOICE_OWNER_NAME ?? '').trim()
  if (!name) {
    try {
      const path = process.env.FN_VOICE_OWNER_FILE || join(homedir(), '.config', 'fn_registry', 'voice_owner.json')
      const cfg = JSON.parse(readFileSync(path, 'utf8')) as { display_name?: unknown }
      if (typeof cfg.display_name === 'string') name = cfg.display_name.trim()
    } catch {
      // no config: fall back to «yo»
    }
  }
  ownerNameCache = /^[\p{L}\p{N} ._-]{1,32}$/u.test(name) ? name : 'yo'
  return ownerNameCache
}

/** Visible transcript label: «🎙 Enmanuel(omi): hola». */
export function voiceDisplayText(text: string, origin: VoiceOrigin, owner: string = voiceOwnerName()): string {
  return `🎙 ${owner}(${origin.mic}): ${unwrapVoiceText(text)}`
}

/**
 * Micrófonos remotos: la persona habla desde otro aparato (el asistente del teléfono, `movil`) y la respuesta se oye
 * allí, así que la sesión no la dice por los altavoces del PC.
 */
export const REMOTE_MICS: ReadonlySet<string> = new Set(['movil'])

export function isRemoteMic(mic: unknown): boolean {
  return typeof mic === 'string' && REMOTE_MICS.has(mic)
}

export function isVoiceOrigin(origin: unknown): origin is VoiceOrigin {
  return (
    typeof origin === 'object' &&
    origin !== null &&
    (origin as { kind?: unknown }).kind === 'voice'
  )
}

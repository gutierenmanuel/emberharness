/**
 * Live voice state for the input area: what the person is saying RIGHT NOW,
 * chunk by chunk, before the phrase closes.
 *
 * The voice child prints a `fragment` event for every chunk of the person's
 * speech the moment it sees it, and an `utterance` when the phrase closes. The
 * utterance is queued as one voice message (see voiceListenRuntime.ts). This
 * module keeps the in-between state so the screen can show it:
 *
 *   listening  -> ready, nothing said
 *   dictating  -> fragments are arriving; `text` is what was said so far
 *   sent       -> the phrase closed and was enqueued (briefly, for feedback)
 *
 * "queued" (waiting for the running tool to finish) is not stored here: it is
 * derived from the command queue by the component, because the queue is the
 * source of truth for whether the model has taken the message yet.
 *
 * Two sources of live text:
 *  - `partial` events (transcriptor_vivo, sub-second): the phrase being said,
 *    with a confirmed part (`text`, normal colour) and a provisional tail
 *    (`provisional`, dim) that may still change. Each event carries the whole
 *    turn so far; ended turns are kept (`partialDone`) until the utterance.
 *  - `fragment` events (chati, seconds late, already final): used only when no
 *    partials came for this phrase (transcriptor_vivo down).
 *
 * Where it is shown (`where`) is decided by voiceInputBridge.ts: inside the
 * prompt when the prompt was empty (`input`), on the line above otherwise
 * (`line`), never overwriting what the person typed. `taken` = the person typed
 * over the voice text in the prompt: it is theirs now, and the phrase is not
 * sent by itself (`kept`). The utterance replaces the live text, so nothing is
 * shown twice and the message sent is the whole phrase, exactly once.
 *
 * Push-to-talk mode (`/escucha ptt`): there is no child and no fragments; the voice comes as a dictation take
 * (begin..end) over the session socket. `pttMode` says the session is in that mode (the idle line then explains
 * how to talk) and `pttTake` that a take is open right now (the words appear in the prompt, dim, as in any
 * external dictation).
 *
 * Pure and clock-injectable; the only side effect is the change signal.
 */

import { createSignal } from './signal.js'

/** A dictation with no new chunk for this long is dropped (the phrase never closed: gate discard, child died). */
export const LIVE_TTL_MS = 12_000
/** How long the "sent" confirmation stays on screen. */
export const SENT_TTL_MS = 2_500
/** Cap on the live text kept: the line shows the tail anyway. */
export const MAX_LIVE_CHARS = 2_000

export type VoiceLivePhase = 'off' | 'listening' | 'dictating' | 'sent' | 'kept'

export type VoiceLiveWhere = 'line' | 'input' | 'taken' | null

export type VoiceLive = {
  phase: VoiceLivePhase
  /** Confirmed text so far (fragments, or ended partial turns + stable words); empty unless dictating. */
  text: string
  /** Provisional tail (partials only): words that may still change, drawn dim. */
  provisional: string
  /** This phrase is fed by partials (fragments are then ignored). */
  viaPartials: boolean
  /** Text of the partial turns already ended in this phrase. */
  partialDone: string
  /** Turn shown now and its words. */
  partialTurn: string | null
  partialStable: string
  /** Where the live text is drawn (voiceInputBridge.ts). */
  where: VoiceLiveWhere
  mic: string | null
  fragments: number
  /** Epoch ms of the last fragment (for the TTL). */
  fragmentAt: number | null
  /** Epoch ms when the first fragment of the current phrase arrived. */
  startedAt: number | null
  /** Epoch ms when the last phrase was handed to the queue; chars of it (never the text). */
  sentAt: number | null
  sentChars: number
  /** The session listens in push-to-talk mode (`/escucha ptt`). */
  pttMode: boolean
  /** A dictation take is open (begin received, end not yet). */
  pttTake: boolean
}

const OFF: VoiceLive = {
  phase: 'off',
  text: '',
  provisional: '',
  viaPartials: false,
  partialDone: '',
  partialTurn: null,
  partialStable: '',
  where: null,
  mic: null,
  fragments: 0,
  fragmentAt: null,
  startedAt: null,
  sentAt: null,
  sentChars: 0,
  pttMode: false,
  pttTake: false,
}

let state: VoiceLive = OFF
const seenBlocks = new Set<string>()
const changed = createSignal()

export const subscribeVoiceLive = changed.subscribe
/** Snapshot for useSyncExternalStore: the reference changes only on mutation. */
export const getVoiceLive = (): VoiceLive => state

function set(next: VoiceLive): void {
  state = next
  changed.emit()
}

/** Joins a new chunk to the text so far, skipping an exact repeat of the previous chunk. */
export function appendFragment(text: string, chunk: string): string {
  const c = chunk.trim()
  if (!c) return text
  if (!text) return c.slice(0, MAX_LIVE_CHARS)
  if (text === c || text.endsWith(' ' + c)) return text // the same chunk twice in a row
  return `${text} ${c}`.slice(-MAX_LIVE_CHARS)
}

export function voiceLiveReady(): void {
  if (state.phase === 'off') set({ ...OFF, phase: 'listening' })
}

/** Push-to-talk mode started: nothing to wait for (no child), the session is already listening to the dictation. */
export function voiceLivePttReady(): void {
  set({ ...OFF, phase: 'listening', pttMode: true })
}

/** A dictation take opened (`true`) or closed (`false`) in push-to-talk mode. */
export function voiceLivePttTake(open: boolean): void {
  if (state.phase === 'off' || !state.pttMode || state.pttTake === open) return
  set({ ...state, pttTake: open })
}

/** The child died or listening stopped: nothing is live any more. */
export function voiceLiveReset(): void {
  seenBlocks.clear()
  if (state !== OFF) set(OFF)
}

const CLEAR_LIVE = {
  text: '',
  provisional: '',
  viaPartials: false,
  partialDone: '',
  partialTurn: null,
  partialStable: '',
  where: null,
  fragments: 0,
  fragmentAt: null,
  startedAt: null,
} as const

/** Joins two pieces of text with one space. */
function join2(a: string, b: string): string {
  return a && b ? `${a} ${b}` : a || b
}

/**
 * A `partial` event: the whole current turn so far, `text.slice(0, stableLen)`
 * confirmed and the rest provisional. A new turn folds the previous one into
 * `partialDone` (its end may have been lost).
 */
export function voiceLivePartial(
  e: { text: string; stableLen: number; mic: string; turn: string },
  now: number = Date.now(),
): void {
  if (state.phase === 'off') return
  const cut = Math.max(0, Math.min(e.stableLen, e.text.length))
  const stable = e.text.slice(0, cut).trim()
  const unstable = e.text.slice(cut).trim()
  if (!stable && !unstable) return
  const cont = state.phase === 'dictating' && state.viaPartials
  let done = cont ? state.partialDone : ''
  if (cont && state.partialTurn !== null && state.partialTurn !== e.turn) {
    done = join2(done, join2(state.partialStable, state.provisional))
  }
  set({
    ...state,
    phase: 'dictating',
    viaPartials: true,
    partialDone: done.slice(-MAX_LIVE_CHARS),
    partialTurn: e.turn,
    partialStable: stable,
    text: join2(done, stable).slice(-MAX_LIVE_CHARS),
    provisional: unstable.slice(-MAX_LIVE_CHARS),
    mic: e.mic,
    fragments: cont ? state.fragments : 0,
    fragmentAt: now,
    startedAt: cont ? state.startedAt : now,
  })
}

/** A `partial_end`: the turn closed (kept = its words stay until the utterance; else they are withdrawn). */
export function voiceLivePartialEnd(e: { turn: string | null; kept: boolean; all?: boolean }, now: number = Date.now()): void {
  if (state.phase !== 'dictating' || !state.viaPartials) return
  if (!e.all && e.turn !== state.partialTurn) return
  const keep = e.kept && !e.all
  const done = keep ? join2(state.partialDone, join2(state.partialStable, state.provisional)) : state.partialDone
  if (!done) {
    voiceLiveDiscard()
    return
  }
  set({ ...state, partialDone: done, partialTurn: null, partialStable: '', text: done, provisional: '', fragmentAt: now })
}

/** voiceInputBridge.ts tells where the live text is drawn. */
export function voiceLiveWhere(where: VoiceLiveWhere): void {
  if (state.phase === 'off' || state.where === where) return
  set({ ...state, where })
}

export function voiceLiveFragment(e: { text: string; mic: string; blockId?: string | number | null }, now: number = Date.now()): void {
  if (state.phase === 'off') return
  if (state.phase === 'dictating' && state.viaPartials) return // partials already show this speech, earlier
  if (e.blockId !== undefined && e.blockId !== null) {
    const k = `${e.mic}:${e.blockId}`
    if (seenBlocks.has(k)) return // the same chunk delivered twice
    seenBlocks.add(k)
    if (seenBlocks.size > 200) seenBlocks.delete(seenBlocks.values().next().value as string)
  }
  const dictating = state.phase === 'dictating'
  const text = appendFragment(dictating ? state.text : '', e.text)
  if (!text || (dictating && text === state.text)) return // nothing new to show
  set({
    ...state,
    phase: 'dictating',
    text,
    mic: e.mic,
    fragments: (dictating ? state.fragments : 0) + 1,
    fragmentAt: now,
    startedAt: dictating ? state.startedAt : now,
  })
}

/** The phrase closed and was enqueued: the live text gives way to the queued message. */
export function voiceLiveSent(chars: number, now: number = Date.now()): void {
  if (state.phase === 'off') return
  set({ ...state, ...CLEAR_LIVE, phase: 'sent', sentAt: now, sentChars: chars })
}

/** The person typed over the voice text in the prompt: it stays there as theirs and the phrase is not sent by itself. */
export function voiceLiveKept(now: number = Date.now()): void {
  if (state.phase === 'off') return
  set({ ...state, ...CLEAR_LIVE, phase: 'kept', sentAt: now, sentChars: 0 })
}

/** The phrase went elsewhere (routed to another session) or the gate discarded it: drop the live text. */
export function voiceLiveDiscard(): void {
  if (state.phase === 'off') return
  set({ ...state, ...CLEAR_LIVE, phase: 'listening' })
}

/** Time-based decay; returns true when the state changed. Called by the component's timer. */
export function voiceLiveExpire(now: number = Date.now()): boolean {
  if (state.phase === 'dictating' && state.fragmentAt !== null && now - state.fragmentAt >= LIVE_TTL_MS) {
    voiceLiveDiscard()
    return true
  }
  if ((state.phase === 'sent' || state.phase === 'kept') && state.sentAt !== null && now - state.sentAt >= SENT_TTL_MS) {
    set({ ...state, phase: 'listening' })
    return true
  }
  return false
}

/** Ms until the next decay is due, or null when nothing decays. */
export function voiceLiveNextExpiry(now: number = Date.now()): number | null {
  if (state.phase === 'dictating' && state.fragmentAt !== null) return Math.max(0, state.fragmentAt + LIVE_TTL_MS - now)
  if ((state.phase === 'sent' || state.phase === 'kept') && state.sentAt !== null) return Math.max(0, state.sentAt + SENT_TTL_MS - now)
  return null
}

export type VoiceLineKind =
  | 'off'
  | 'listening'
  | 'dictating'
  | 'in-prompt'
  | 'sent'
  | 'kept'
  | 'queued'
  | 'ptt-idle'
  | 'ptt-take'

export type VoiceLineView = { kind: VoiceLineKind; text: string; provisional: string; waiting: number }

/**
 * What the line above the input shows. Priority: dictating (what is being said
 * now) > queued (a voice message the model has not taken yet) > sent > listening.
 */
export function voiceLineView(s: VoiceLive, queuedVoice: number): VoiceLineView {
  const v = (kind: VoiceLineKind, text = '', provisional = '', waiting = 0): VoiceLineView => ({ kind, text, provisional, waiting })
  if (s.phase === 'off') return v('off')
  if (s.pttTake) return v('ptt-take', '', '', queuedVoice)
  if (s.phase === 'dictating') {
    // In the prompt the text is already visible (confirmed normal, provisional dim): the line only says so.
    if (s.where === 'input') return v('in-prompt', '', '', queuedVoice)
    return v('dictating', s.text, s.provisional, queuedVoice)
  }
  if (queuedVoice > 0) return v('queued', '', '', queuedVoice)
  if (s.phase === 'sent') return v('sent')
  if (s.phase === 'kept') return v('kept')
  if (s.pttMode) return v('ptt-idle')
  return v('listening')
}

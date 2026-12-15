/**
 * Native listening mode, step 2: the person's voice enters the session as a
 * normal user message with origin `voice`.
 *
 * A Python child process (`stream_voice_dictation.py`) does the audio work and
 * prints JSONL on stdout, one JSON object per line:
 *
 *   {"type":"ready"}
 *   {"type":"speech_start","mic":"omi","t0":...,"row_id":"...","barge":true,"barge_reason":"persona"}   (a chunk of the
 *    person's voice arrived; `barge:false` = late final of something said before the assistant started talking, or a
 *    doubtful voice: it must NOT cut the spoken output; no `barge` field = old child = cut as before)
 *   {"type":"fragment","text":"...","mic":"omi","t0":...,"t1":...,"block_id":"r1"}   (one chunk of the person's speech,
 *    the moment the child sees it, before the phrase closes: shown live above the input, see voiceLiveState.ts)
 *   {"type":"partial","text":"...","stable_len":12,"mic":"omi","turn":"1:7"}   (transcriptor_vivo, several per second:
 *    the whole current turn, text[:stable_len] confirmed and the rest provisional; drawn live in the prompt by
 *    voiceInputBridge.ts, confirmed in normal colour and the provisional tail dim; never sent by itself)
 *   {"type":"partial_end","mic":"omi","turn":"1:7","kept":true}   (that turn closed; kept=false withdraws it, e.g. echo;
 *    "all":true with turn null withdraws every turn)
 *   {"type":"discard","mic":"omi"}   (the phrase will not be delivered: drop the live text)
 *   {"type":"utterance","text":"...","mic":"omi","t0":...,"t1":...,"fragments":3}
 *   (with "continuation":true when it is a late tail of the previous phrase:
 *    glued to the previous voice message if that one is still waiting in the queue;
 *    since the immediate-delivery change EVERY utterance is glued to a voice message still waiting)
 *
 *   {"type":"focus","target":"session:123","label":"oso naranja"}   (voice focus changed / at start)
 *   {"type":"routed","target":"page:calibrar","label":"calibración"} (a phrase went elsewhere; no text)
 *
 * and accepts `{"spoken":"text"}\n` on stdin (anti-echo: what the assistant
 * says aloud). This module spawns it, parses its output tolerantly, restarts
 * it with backoff when it dies and enqueues every utterance in the command
 * queue. Only one fnharness session at a time listens (lock file with PID).
 *
 * Two modes. `on`: the child above listens all the time. `ptt` (push to talk, `/escucha ptt`): NO child and no
 * lock, the session hears nothing of the house; its only voice input is the dictation of chati (key F9, or a
 * touch on the Omi button that the bridge turns into the same chati API with this session's pid), which arrives
 * over the session socket as a dictation take (externalDictation.ts: begin / update / end). In `ptt`: a `begin`
 * cuts the spoken output (barge-in), the live words show in the prompt (dim) and the line says `dictando…`, and
 * the `end` with text SENDS the phrase by itself as a voice message (origin voice, so the answer is spoken exactly
 * as in `on`; typed turns are not). While in `ptt` the session writes `$XDG_RUNTIME_DIR/voz-ptt-sesion.json`
 * (`{"pid","since"}`, `since` in epoch seconds) so the Omi bridge knows which session to aim the dictation at.
 *
 * Off unless FNHARNESS_VOICE_LISTEN=1|on|ptt (the REPL hook decides). Privacy: what
 * is said is never written to a log from here, only counters and lengths.
 */

import { spawn as nodeSpawn, type ChildProcess } from 'child_process'
import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { createInterface } from 'readline'
import type { QueuedCommand } from '../types/textInputTypes.js'
import { logForDebugging } from './debug.js'
import { enqueue as realEnqueue, getCommandQueue, remove as removeQueued } from './messageQueueManager.js'
import { sanitizeMic, type VoiceOrigin } from './voiceOrigin.js'
import { voiceTrace } from './voiceTrace.js'
import { externalDictation, type DictationObserver } from './externalDictation.js'
import { createVoiceInputBridge, type VoiceInputBridge } from './voiceInputBridge.js'
import {
  voiceLiveDiscard,
  voiceLiveFragment,
  voiceLiveKept,
  voiceLivePartial,
  voiceLivePartialEnd,
  voiceLivePttReady,
  voiceLivePttTake,
  voiceLiveReady,
  voiceLiveReset,
  voiceLiveSent,
} from './voiceLiveState.js'

const REGISTRY_ROOT = process.env.FN_REGISTRY_ROOT ?? join(homedir(), 'fn_registry')
export const DEFAULT_VOICE_CMD = `${REGISTRY_ROOT}/python/.venv/bin/python3 -u ${REGISTRY_ROOT}/python/functions/pipelines/stream_voice_dictation.py`

/** Hard cap on one utterance: anything longer is a runaway producer, not speech. */
export const MAX_UTTERANCE_CHARS = 8000

// ── pure helpers ─────────────────────────────────────────────────────────

export type VoiceEvent =
  | { type: 'ready' }
  | { type: 'speech_start'; mic: string; t0?: number; rowId?: string; barge?: boolean; bargeReason?: string }
  | { type: 'fragment'; text: string; mic: string; t0?: number; t1?: number; blockId?: string | number }
  | { type: 'partial'; text: string; stableLen: number; mic: string; turn: string }
  | { type: 'partial_end'; mic: string; turn: string | null; kept: boolean; all?: boolean }
  | { type: 'discard'; mic: string }
  | {
      type: 'utterance'
      text: string
      mic: string
      t0?: number
      t1?: number
      fragments?: number
      continuation?: boolean
    }
  | { type: 'focus'; target: string; label: string }
  | { type: 'routed'; target: string; label: string }

/** What the `speech_start` callback / barge-in handler receives. `barge === false`: do not cut the spoken output. */
export type SpeechStartInfo = { mic: string; t0?: number; barge?: boolean; bargeReason?: string }

/** Where the person's voice goes ("enfoca a <destino>"): `self` = this session. Never what was said. */
export type VoiceFocus = { target: string; label: string }

const MAX_FOCUS_CHARS = 120

function focusField(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_FOCUS_CHARS) : ''
}

/** One stdout line → event, or null for anything that is not a well-formed event (never throws). */
export function parseVoiceLine(line: string): VoiceEvent | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return null
  let o: unknown
  try {
    o = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (typeof o !== 'object' || o === null) return null
  const r = o as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  switch (r.type) {
    case 'ready':
      return { type: 'ready' }
    case 'speech_start':
      return {
        type: 'speech_start',
        mic: sanitizeMic(r.mic),
        t0: num(r.t0),
        ...(typeof r.row_id === 'string' || typeof r.row_id === 'number' ? { rowId: String(r.row_id).slice(0, 64) } : {}),
        ...(typeof r.barge === 'boolean' ? { barge: r.barge } : {}),
        ...(typeof r.barge_reason === 'string' ? { bargeReason: focusField(r.barge_reason) } : {}),
      }
    case 'fragment': {
      if (typeof r.text !== 'string') return null
      const text = r.text.trim().slice(0, MAX_UTTERANCE_CHARS)
      if (!text) return null
      const id = r.block_id
      return {
        type: 'fragment',
        text,
        mic: sanitizeMic(r.mic),
        t0: num(r.t0),
        t1: num(r.t1),
        ...(typeof id === 'string' || typeof id === 'number' ? { blockId: id } : {}),
      }
    }
    case 'partial': {
      if (typeof r.text !== 'string') return null
      const text = r.text.trim().slice(0, MAX_UTTERANCE_CHARS)
      if (!text) return null
      const sl = num(r.stable_len)
      return {
        type: 'partial',
        text,
        stableLen: sl === undefined ? 0 : Math.max(0, Math.min(Math.floor(sl), text.length)),
        mic: sanitizeMic(r.mic),
        turn: typeof r.turn === 'string' || typeof r.turn === 'number' ? String(r.turn).slice(0, 64) : '',
      }
    }
    case 'partial_end':
      return {
        type: 'partial_end',
        mic: sanitizeMic(r.mic),
        turn: typeof r.turn === 'string' || typeof r.turn === 'number' ? String(r.turn).slice(0, 64) : null,
        kept: r.kept === true,
        ...(r.all === true ? { all: true } : {}),
      }
    case 'discard':
      return { type: 'discard', mic: sanitizeMic(r.mic) }
    case 'utterance': {
      if (typeof r.text !== 'string') return null
      const text = r.text.trim().slice(0, MAX_UTTERANCE_CHARS)
      if (!text) return null
      return {
        type: 'utterance',
        text,
        mic: sanitizeMic(r.mic),
        t0: num(r.t0),
        t1: num(r.t1),
        fragments: num(r.fragments),
        ...(r.continuation === true ? { continuation: true } : {}),
      }
    }
    case 'focus':
    case 'routed': {
      const target = focusField(r.target)
      if (!target) return null
      return { type: r.type, target, label: focusField(r.label) }
    }
    default:
      return null
  }
}

/** The queued command for one utterance: a normal prompt of the person (never meta). */
export function buildVoiceCommand(text: string, mic: string): QueuedCommand {
  const origin: VoiceOrigin = { kind: 'voice', mic: sanitizeMic(mic) }
  return {
    mode: 'prompt',
    value: text,
    priority: 'next',
    origin,
    skipSlashCommands: true,
  } as QueuedCommand
}

/** The queue as seen by the listener (injectable for tests). */
export type VoiceQueueAccess = {
  getAll: () => QueuedCommand[]
  remove: (cmds: QueuedCommand[]) => void
}

/**
 * Voice messages are delivered in groups, like the old Monitor: if an earlier
 * voice message is still waiting in the queue (the model has not taken it yet,
 * e.g. it is in the middle of a long turn), the new text is glued to it, so the
 * model gets ONE message with everything said, and the queue preview shows one
 * growing entry instead of one line per chunk. Returns the glued command (the
 * old one was removed from the queue; the caller enqueues the result), or null
 * when nothing voice is waiting (then the utterance is a message of its own).
 */
export function glueVoiceIntoQueue(q: VoiceQueueAccess, text: string, mic: string): QueuedCommand | null {
  const all = q.getAll()
  for (let i = all.length - 1; i >= 0; i--) {
    const c = all[i]!
    const o = c.origin as VoiceOrigin | undefined
    if (o?.kind === 'voice' && typeof c.value === 'string' && c.agentId === undefined) {
      q.remove([c])
      return buildVoiceCommand(`${c.value} ${text}`.slice(0, MAX_UTTERANCE_CHARS), mic)
    }
  }
  return null
}

/** Splits a command line into argv: whitespace separated, single/double quotes group. */
export function splitCommand(cmd: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let has = false
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      has = true
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur)
      cur = ''
      has = false
    } else cur += ch
  }
  if (cur || has) out.push(cur)
  return out
}

/** Restart delay: 1 s, 2 s, 4 s ... capped at 30 s. */
export function defaultBackoff(attempt: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, attempt - 1))
}

/** Listening modes: always listening (`on`) or push to talk (`ptt`, dictation only). */
export type VoiceListenMode = 'on' | 'ptt'

/** Microphone name that the voice messages of the push-to-talk dictation carry. */
export const PTT_MIC = 'dictado'

/** File with the session that is in `ptt` ({"pid","since"}), read by the Omi bridge to aim the dictation. */
export function defaultPttSessionPath(): string {
  return join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'voz-ptt-sesion.json')
}

export function defaultLockPath(): string {
  return join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'fnharness-voice.lock')
}

// ── lock (only one session listens) ──────────────────────────────────────

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: exists but belongs to someone else.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export type VoiceLock = { release: () => void }

/**
 * Takes the lock file, writing our PID. A lock whose PID is dead is stale and
 * is recovered. Returns null when a live process (this one included) holds it.
 */
export function acquireVoiceLock(path: string, pid: number = process.pid): VoiceLock | null {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600)
      try {
        writeSync(fd, String(pid))
      } finally {
        closeSync(fd)
      }
      return {
        release() {
          try {
            if (Number.parseInt(readFileSync(path, 'utf8'), 10) === pid) unlinkSync(path)
          } catch {}
        },
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return null
    }
    let holder = NaN
    try {
      holder = Number.parseInt(readFileSync(path, 'utf8'), 10)
    } catch {
      continue // vanished between the open and the read: try again
    }
    if (Number.isInteger(holder) && holder > 0 && pidAlive(holder)) return null
    try {
      unlinkSync(path) // stale (dead PID or garbage): recover it
    } catch {}
  }
  return null
}

// ── listener ─────────────────────────────────────────────────────────────

export type VoiceListenOptions = {
  /** Command line of the child; default FNHARNESS_VOICE_CMD or DEFAULT_VOICE_CMD. */
  cmd?: string
  lockPath?: string
  enqueue?: (cmd: QueuedCommand) => void
  /** Queue access used to glue consecutive utterances into one voice message while it waits. */
  queue?: VoiceQueueAccess
  onSpeechStart?: (e: SpeechStartInfo) => void
  /** A chunk of the person's speech arrived (live text); counters only. */
  onFragment?: (e: { mic: string; chars: number }) => void
  /** `on` (default) or `ptt` (no child: only the dictation takes of chati; see the header). */
  mode?: VoiceListenMode
  /** Where `ptt` writes its session file (tests). */
  pttSessionPath?: string
  /** Dictation channel `ptt` observes (tests); default the session's `externalDictation`. */
  dictation?: { setObserver: (obs: DictationObserver | null) => void }
  /** Called after the command was enqueued (e.g. to wake the queue processor). */
  onUtterance?: (e: { mic: string; chars: number }) => void
  spawn?: typeof nodeSpawn
  backoff?: (attempt: number) => number
  /** A child alive this long resets the backoff. */
  stableMs?: number
  /** Logger; receives counters only, never what was said. */
  log?: (msg: string) => void
  /** Draws the live text inside the prompt; default the real one (externalDictation). null = line above only. */
  inputBridge?: VoiceInputBridge | null
}

export type VoiceStatus = {
  running: boolean
  ready: boolean
  pid: number | null
  restarts: number
  utterances: number
  lockHeld: boolean
  /** Between `speech_start` and the next `utterance`: the person is talking. */
  speaking: boolean
  /** Mic and time (epoch ms) of the last utterance. Never what was said. */
  lastMic: string | null
  lastAt: number | null
  /** Current voice focus as reported by the child; null until it says. */
  focus: VoiceFocus | null
  /** Phrases the child sent to another destination instead of this session. */
  routed: number
  /** Utterances glued to a voice message still waiting in the queue (one message for the whole burst). */
  glued: number
  /** `on` / `ptt` while running; null when off. */
  mode: VoiceListenMode | null
}

/** The `voice` block of the status bar: microphone state, never text. */
export type VoiceStatusJson = {
  listening: boolean
  speaking: boolean
  last: { mic: string; at: number } | null
  /** Destination of the voice ("self" = this session); null when unknown. */
  focus: VoiceFocus | null
  /** `on` / `ptt`; null when off. */
  mode: VoiceListenMode | null
}

export function voiceStatusJson(s: VoiceStatus): VoiceStatusJson {
  return {
    listening: s.running && s.ready,
    speaking: s.speaking,
    last: s.lastMic !== null && s.lastAt !== null ? { mic: s.lastMic, at: s.lastAt } : null,
    focus: s.focus,
    mode: s.running ? s.mode : null,
  }
}

const IDLE_STATUS: VoiceStatus = {
  running: false,
  ready: false,
  pid: null,
  restarts: 0,
  utterances: 0,
  lockHeld: false,
  speaking: false,
  lastMic: null,
  lastAt: null,
  focus: null,
  routed: 0,
  glued: 0,
  mode: null,
}

export type VoiceStartResult =
  | { started: true }
  | { started: false; reason: 'locked' | 'already_running' | 'empty_cmd' | 'no_dictation' }

export type VoiceListener = {
  start: () => VoiceStartResult
  stop: () => void
  status: () => VoiceStatus
  noteSpoken: (text: string) => boolean
}

export function createVoiceListener(opts: VoiceListenOptions = {}): VoiceListener {
  const log = opts.log ?? logForDebugging
  const enqueueFn = opts.enqueue ?? realEnqueue
  const queueAccess: VoiceQueueAccess = opts.queue ?? { getAll: getCommandQueue, remove: removeQueued }
  let glued = 0
  const spawnFn = opts.spawn ?? nodeSpawn
  const backoff = opts.backoff ?? defaultBackoff
  const stableMs = opts.stableMs ?? 10_000
  const lockPath = opts.lockPath ?? defaultLockPath()

  let lock: VoiceLock | null = null
  let child: ChildProcess | null = null
  let running = false
  let ready = false
  let restarts = 0
  let utterances = 0
  let speaking = false
  let lastMic: string | null = null
  let lastAt: number | null = null
  let focus: VoiceFocus | null = null
  let routed = 0
  const mode: VoiceListenMode = opts.mode ?? 'on'
  const pttPath = opts.pttSessionPath ?? defaultPttSessionPath()
  const dictation = opts.dictation ?? externalDictation
  let pttFileOwned = false
  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let startedAt = 0
  const bridge = opts.inputBridge === undefined ? createVoiceInputBridge() : opts.inputBridge
  let detachBridge: (() => void) | null = null

  function handleLine(line: string): void {
    const ev = parseVoiceLine(line)
    if (!ev) return
    try {
      if (ev.type === 'ready') {
        ready = true
        voiceLiveReady()
        log('[voice] hijo listo')
      } else if (ev.type === 'speech_start') {
        speaking = true
        voiceTrace('speech_start_recv', ev.rowId, { mic: ev.mic, barge: ev.barge ?? null, reason: ev.bargeReason ?? null })
        opts.onSpeechStart?.({ mic: ev.mic, t0: ev.t0, barge: ev.barge, bargeReason: ev.bargeReason })
      } else if (ev.type === 'fragment') {
        voiceLiveFragment({ text: ev.text, mic: ev.mic, blockId: ev.blockId })
        opts.onFragment?.({ mic: ev.mic, chars: ev.text.length })
      } else if (ev.type === 'partial') {
        voiceLivePartial({ text: ev.text, stableLen: ev.stableLen, mic: ev.mic, turn: ev.turn })
      } else if (ev.type === 'partial_end') {
        voiceLivePartialEnd({ turn: ev.turn, kept: ev.kept, all: ev.all })
      } else if (ev.type === 'discard') {
        speaking = false
        voiceLiveDiscard()
      } else if (ev.type === 'focus') {
        focus = { target: ev.target, label: ev.label }
        log(`[voice] enfoque: ${ev.target}`)
      } else if (ev.type === 'routed') {
        routed += 1
        speaking = false
        voiceLiveDiscard()
        focus = { target: ev.target, label: ev.label }
        log(`[voice] frase enviada a ${ev.target} (#${routed})`)
      } else {
        utterances += 1
        speaking = false
        voiceTrace('voice_utterance_recv', undefined, { chars: ev.text.length, mic: ev.mic, fragments: ev.fragments ?? null })
        lastMic = ev.mic
        lastAt = Date.now()
        if (bridge?.takenOver()) {
          // The person typed over the voice text in the prompt: it is theirs now, they send it.
          voiceLiveKept()
          log(`[voice] frase #${utterances} (${ev.text.length} car.) se queda en el prompt: la persona escribió encima`)
          return
        }
        deliver(ev.text, ev.mic)
      }
    } catch (e) {
      log(`[voice] error procesando evento: ${(e as Error).name}`)
    }
  }

  /** Enqueues one phrase as a voice message (glued to one still waiting) and counts it; never logs the text. */
  function deliver(text: string, mic: string): void {
    speaking = false
    lastMic = mic
    lastAt = Date.now()
    const joined = glueVoiceIntoQueue(queueAccess, text, mic)
    enqueueFn(joined ?? buildVoiceCommand(text, mic))
    voiceLiveSent(text.length)
    if (joined) glued += 1
    log(`[voice] frase #${utterances} (${text.length} car.)${joined ? ' pegada a la anterior' : ''}`)
    opts.onUtterance?.({ mic, chars: text.length })
  }

  // ── ptt: no child; the takes of the dictation channel are the voice ──
  const pttObserver: DictationObserver = {
    onBegin() {
      // The person presses to talk: the session shuts up, like a speech_start with barge:true.
      voiceLivePttTake(true)
      voiceTrace('ptt_begin', undefined, {})
      opts.onSpeechStart?.({ mic: PTT_MIC, barge: true, bargeReason: 'ptt' })
    },
    onEnd(text, mic) {
      const said = text.trim().slice(0, MAX_UTTERANCE_CHARS)
      if (!said) return false
      const from = mic ? sanitizeMic(mic) : PTT_MIC
      voiceTrace('voice_utterance_recv', undefined, { chars: said.length, mic: from, fragments: null })
      utterances += 1
      deliver(said, from)
      return true
    },
    onClose() {
      voiceLivePttTake(false)
    },
  }
  const onProcessExit = () => releasePttFile()

  function writePttFile(): void {
    try {
      writeFileSync(pttPath, JSON.stringify({ pid: process.pid, since: Math.floor(Date.now() / 1000) }), { mode: 0o600 })
      pttFileOwned = true
      process.once('exit', onProcessExit)
    } catch (e) {
      log(`[voice] no se pudo escribir ${pttPath}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).name}`)
    }
  }

  /** Removes the session file only if it is still ours (another session may have taken `ptt` since). */
  function releasePttFile(): void {
    process.off('exit', onProcessExit)
    if (!pttFileOwned) return
    pttFileOwned = false
    try {
      const o = JSON.parse(readFileSync(pttPath, 'utf8')) as { pid?: unknown }
      if (o.pid === process.pid) unlinkSync(pttPath)
    } catch {}
  }

  function launch(): void {
    timer = null
    if (!running) return
    const argv = splitCommand(opts.cmd ?? process.env.FNHARNESS_VOICE_CMD ?? DEFAULT_VOICE_CMD)
    let c: ChildProcess
    try {
      c = spawnFn(argv[0]!, argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] })
    } catch (e) {
      log(`[voice] no se pudo lanzar el hijo: ${(e as Error).name}`)
      scheduleRestart()
      return
    }
    child = c
    ready = false
    speaking = false
    startedAt = Date.now()
    let dead = false
    const onDeath = (why: string) => {
      if (dead) return
      dead = true
      if (child === c) child = null
      ready = false
      speaking = false
      voiceLiveReset()
      log(`[voice] hijo terminado (${why})`)
      if (running) scheduleRestart()
    }
    c.stdin?.on('error', () => {})
    if (c.stdout) {
      const rl = createInterface({ input: c.stdout })
      rl.on('line', handleLine)
    }
    c.on('error', e => onDeath(`error ${(e as NodeJS.ErrnoException).code ?? 'desconocido'}`))
    c.on('exit', code => onDeath(`exit ${code}`))
  }

  function scheduleRestart(): void {
    if (!running || timer) return
    if (Date.now() - startedAt >= stableMs) attempt = 0
    attempt += 1
    restarts += 1
    const delay = backoff(attempt)
    log(`[voice] reintento #${restarts} en ${delay} ms`)
    timer = setTimeout(launch, delay)
    timer.unref?.()
  }

  return {
    start() {
      if (running) return { started: false, reason: 'already_running' }
      if (mode === 'ptt') {
        if (process.env.FNHARNESS_DICTATION === '0') return { started: false, reason: 'no_dictation' }
        running = true
        ready = true
        dictation.setObserver(pttObserver)
        writePttFile()
        voiceLivePttReady()
        log('[voice] modo ptt: sin hijo, la voz llega por el dictado de chati')
        return { started: true }
      }
      if (splitCommand(opts.cmd ?? process.env.FNHARNESS_VOICE_CMD ?? DEFAULT_VOICE_CMD).length === 0) {
        return { started: false, reason: 'empty_cmd' }
      }
      lock = acquireVoiceLock(lockPath)
      if (!lock) {
        log('[voice] otra sesión ya escucha (lock tomado)')
        return { started: false, reason: 'locked' }
      }
      running = true
      attempt = 0
      detachBridge = bridge ? bridge.attach() : null
      launch()
      return { started: true }
    },
    stop() {
      if (mode === 'ptt' && running) {
        dictation.setObserver(null)
        releasePttFile()
      }
      running = false
      if (timer) clearTimeout(timer)
      timer = null
      const c = child
      child = null
      ready = false
      speaking = false
      voiceLiveReset()
      detachBridge?.()
      detachBridge = null
      try {
        c?.kill('SIGTERM')
      } catch {}
      lock?.release()
      lock = null
    },
    status() {
      return {
        running,
        ready,
        pid: child?.pid ?? null,
        restarts,
        utterances,
        lockHeld: lock !== null,
        speaking,
        lastMic,
        lastAt,
        focus,
        routed,
        glued,
        mode: running ? mode : null,
      }
    },
    noteSpoken(text) {
      const stdin = child?.stdin
      if (!stdin || stdin.destroyed || !stdin.writable) return false
      try {
        stdin.write(JSON.stringify({ spoken: text }) + '\n')
        return true
      } catch {
        return false
      }
    },
  }
}

// ── process-wide instance ────────────────────────────────────────────────

let active: VoiceListener | null = null
let speechStartHandler: ((e: SpeechStartInfo) => void) | undefined
let stopHandler: (() => void) | undefined

/** Registers a hook run when listening stops (the spoken output cancels what is queued). */
export function setStopHandler(fn: (() => void) | undefined): void {
  stopHandler = fn
}

/** Mode the environment asks for at boot: `1` / `on` → on, `ptt` → ptt, anything else → null (off). */
export function voiceListenEnvMode(env: NodeJS.ProcessEnv = process.env): VoiceListenMode | null {
  const v = (env.FNHARNESS_VOICE_LISTEN ?? '').trim().toLowerCase()
  if (v === '1' || v === 'on') return 'on'
  if (v === 'ptt') return 'ptt'
  return null
}

/** True when the environment asks this process to start listening (boot request only). */
export function voiceListenEnabled(): boolean {
  return voiceListenEnvMode() !== null
}

/**
 * True only while THIS process has a listener running (the REPL started it and it
 * holds the voice lock). Spoken output is gated on this, never on the inherited
 * environment variable: a child that merely inherits FNHARNESS_VOICE_LISTEN=1, a
 * `-p` run, or a session after `/escucha off` must stay silent.
 */
export function voiceListenActive(): boolean {
  return active?.status().running === true
}

/** Registers the (future) barge-in hook; called on every `speech_start`. */
export function setSpeechStartHandler(fn: ((e: SpeechStartInfo) => void) | undefined): void {
  speechStartHandler = fn
}

export function startVoiceListen(opts: VoiceListenOptions = {}): VoiceStartResult {
  if (active?.status().running) return { started: false, reason: 'already_running' }
  active = createVoiceListener({ onSpeechStart: e => speechStartHandler?.(e), ...opts })
  const r = active.start()
  if (!r.started) active = null
  return r
}

/** What asking for a mode did: started from off, switched the running one, was already in it, or could not start. */
export type VoiceModeResult =
  | { kind: 'started' }
  | { kind: 'switched'; from: VoiceListenMode }
  | { kind: 'same' }
  | { kind: 'failed'; reason: 'locked' | 'empty_cmd' | 'no_dictation' }

/**
 * Puts the listening in `mode`. Off → starts it. Running in the other mode → the old listener is replaced (the
 * child of `on` is killed and its lock released, or the `ptt` observer and session file are removed) without
 * cutting the spoken output that is playing; if the new one cannot start (`on` with the lock taken by another
 * session) the previous mode is restored.
 */
export function applyVoiceListenMode(mode: VoiceListenMode, opts: VoiceListenOptions = {}): VoiceModeResult {
  bootRetryCancel?.() // an explicit choice wins over a boot start still waiting for the lock
  bootRetryCancel = null
  const prev = active?.status().running ? (active.status().mode ?? 'on') : null
  if (prev === mode) return { kind: 'same' }
  if (prev !== null) {
    active?.stop()
    active = null
  }
  const r = startVoiceListen({ ...opts, mode })
  if (r.started) return prev === null ? { kind: 'started' } : { kind: 'switched', from: prev }
  if (prev !== null) startVoiceListen({ ...opts, mode: prev })
  return { kind: 'failed', reason: r.reason === 'already_running' ? 'locked' : r.reason }
}

/** Default wait for the voice lock at boot: FNHARNESS_VOICE_LOCK_WAIT_MS or two minutes. */
export function bootLockWaitMs(): number {
  const n = Number.parseInt(process.env.FNHARNESS_VOICE_LOCK_WAIT_MS ?? '', 10)
  return Number.isFinite(n) && n >= 0 ? n : 120_000
}

/**
 * Boot-time start that tolerates a lock still held by another session. A session
 * relaunched with `--resume` (restart_fnharness_session_with_voice) comes up while
 * the old one is still alive and listening; the old one only gets SIGTERM after
 * the new one exists. Without retrying, the new session found the lock taken and
 * never listened. While `start` answers `locked`, it is retried every
 * `intervalMs` until `waitMs` runs out. Returns a cancel function (unmount).
 */
export function retryVoiceStartWhileLocked(
  start: () => VoiceStartResult,
  opts: { waitMs?: number; intervalMs?: number; log?: (msg: string) => void; onDone?: (r: VoiceStartResult) => void } = {},
): () => void {
  const waitMs = opts.waitMs ?? bootLockWaitMs()
  const intervalMs = opts.intervalMs ?? 1000
  const log = opts.log ?? logForDebugging
  const deadline = Date.now() + waitMs
  let timer: ReturnType<typeof setTimeout> | null = null
  let cancelled = false
  const attempt = (): void => {
    timer = null
    if (cancelled) return
    const r = start()
    if (r.started || r.reason !== 'locked' || Date.now() >= deadline) {
      if (!r.started && r.reason === 'locked') log(`[voice] el lock sigue tomado tras ${waitMs} ms: esta sesión no escucha`)
      else if (r.started) log('[voice] escucha activa')
      opts.onDone?.(r)
      return
    }
    timer = setTimeout(attempt, intervalMs)
    timer.unref?.()
  }
  attempt()
  return () => {
    cancelled = true
    if (timer) clearTimeout(timer)
    timer = null
  }
}

let bootRetryCancel: (() => void) | null = null

/** Boot start (FNHARNESS_VOICE_LISTEN=1|on|ptt): waits for the lock; `/escucha off` (stopVoiceListen) cancels the wait. */
export function startVoiceListenAtBoot(opts: VoiceListenOptions = {}): () => void {
  bootRetryCancel?.()
  const cancel = retryVoiceStartWhileLocked(() => startVoiceListen(opts))
  bootRetryCancel = cancel
  return cancel
}

export function stopVoiceListen(): void {
  bootRetryCancel?.()
  bootRetryCancel = null
  const wasActive = active !== null
  active?.stop()
  active = null
  if (wasActive) stopHandler?.()
}

export function voiceListenStatus(): VoiceStatus {
  return active?.status() ?? IDLE_STATUS
}

/** Tells the child what the assistant said aloud (anti-echo). False when nothing is listening. */
export function noteSpoken(text: string): boolean {
  return active?.noteSpoken(text) ?? false
}

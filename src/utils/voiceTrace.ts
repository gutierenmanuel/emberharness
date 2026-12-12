/**
 * End-to-end voice trace, fnharness side (contract: fn_registry/docs/voz_traza.md).
 *
 * One JSON line per event appended to `<dir>/fnharness.jsonl`, where `<dir>` is `FN_VOICE_TRACE_DIR` or
 * `$XDG_RUNTIME_DIR/voz-traza`: `{"ts_ms":<epoch ms>,"comp":"fnharness","ev":"...","corr":"..."?, ...fields}`.
 * Same line the Python writer (`append_voice_trace_event_py_infra`) produces, so both sides share one clock.
 *
 * - On by default; `FN_VOICE_TRACE=0` turns it off.
 * - Under `bun test` (NODE_ENV=test) it stays off unless `FN_VOICE_TRACE_DIR` is set explicitly, so the test suite
 *   never writes into the real runtime directory.
 * - When the file passes MAX_TRACE_BYTES it is renamed to `fnharness.jsonl.1` (the previous `.1` is overwritten).
 * - Never throws and never takes text: callers pass lengths and ids only (privacy rule of the listening mode).
 * - `appendFileSync` is deliberate: an event is one short line and the trace must keep the order of the calls.
 */

import { appendFileSync, mkdirSync, renameSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

export const MAX_TRACE_BYTES = 20 * 1024 * 1024
const COMP = 'fnharness'

export function voiceTraceDir(): string {
  const explicit = process.env.FN_VOICE_TRACE_DIR
  if (explicit) return explicit
  return join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'voz-traza')
}

export function voiceTraceEnabled(): boolean {
  if (process.env.FN_VOICE_TRACE === '0') return false
  if (process.env.NODE_ENV === 'test' && !process.env.FN_VOICE_TRACE_DIR) return false
  return true
}

/** The JSONL line of one event (pure). Reserved keys cannot be overridden by `fields`. */
export function formatVoiceTraceLine(
  ev: string,
  corr: string | undefined,
  fields: Record<string, unknown> | undefined,
  tsMs: number,
): string {
  const { ts_ms: _t, comp: _c, ev: _e, corr: _r, ...rest } = fields ?? {}
  return JSON.stringify({ ts_ms: tsMs, comp: COMP, ev, ...(corr ? { corr } : {}), ...rest }) + '\n'
}

/** Appends one event to the trace. Never throws. */
export function voiceTrace(ev: string, corr?: string, fields?: Record<string, unknown>): void {
  if (!voiceTraceEnabled()) return
  try {
    const dir = voiceTraceDir()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const path = join(dir, `${COMP}.jsonl`)
    try {
      if (statSync(path).size >= MAX_TRACE_BYTES) renameSync(path, `${path}.1`)
    } catch {} // no file yet
    appendFileSync(path, formatVoiceTraceLine(ev, corr, fields, Date.now()), { mode: 0o600 })
  } catch {}
}

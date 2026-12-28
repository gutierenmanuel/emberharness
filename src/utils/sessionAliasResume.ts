/**
 * `--resume <alias>` and `/resume <alias>`: resolve a spoken session alias ("pulpo verde", "🐙 pulpo-verde") to the
 * session id of the MOST RECENT session that carried it.
 *
 * Where aliases live:
 *  - live sessions: `$XDG_RUNTIME_DIR/fnharness-session-names.json` (pid -> alias, see
 *    peerAlias.ts) joined with `<config>/sessions/<pid>.json` (pid -> sessionId);
 *  - past sessions: `<config>/session-aliases.json` (sessionId -> alias), a durable record
 *    that `get_session_alias.py` upserts every time the status line learns the session id of a
 *    session (and that it reads back so a resumed session keeps its alias).
 *
 * Recency is the mtime of the session transcript (`<config>/projects/<project>/<sid>.jsonl`),
 * i.e. last activity, because aliases repeat between sessions over time.
 *
 * The resolution itself is pure (`resolveAliasToSession`); the readers below do the file I/O.
 */
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { matchAliasRef, readSessionAliases, stripAccents } from './peerAlias.js'

export type AliasRecord = {
  sessionId: string
  animal: string
  adjective: string
  emoji: string
  alias: string
  /** Directory the session ran in, when known: a session can only be resumed from there. */
  cwd?: string
}

export type AliasResolution =
  | { kind: 'ok'; sessionId: string; alias: string; candidates: number; cwd?: string }
  | { kind: 'none'; available: string[] }

export const DURABLE_ALIAS_FILE = 'session-aliases.json'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Parse the durable store (sessionId -> record). Tolerant: bad data gives []. */
export function parseDurableAliases(data: unknown): AliasRecord[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  const out: AliasRecord[] = []
  for (const [sessionId, raw] of Object.entries(data as Record<string, unknown>)) {
    if (!UUID_RE.test(sessionId) || !raw || typeof raw !== 'object') continue
    const e = raw as Record<string, unknown>
    if (typeof e.alias !== 'string' || typeof e.animal !== 'string') continue
    out.push({
      sessionId,
      animal: e.animal,
      adjective: typeof e.adjective === 'string' ? e.adjective : '',
      emoji: typeof e.emoji === 'string' ? e.emoji : '',
      alias: e.alias,
      cwd: typeof e.cwd === 'string' ? e.cwd : undefined,
    })
  }
  return out
}

/**
 * Is this --resume value worth treating as an alias (and so worth an error when nothing matches)
 * instead of a free-text search for the picker? Yes when it carries an emoji or reads as exactly
 * two words ("pulpo verde", "pulpo-verde"), the shape of every alias.
 */
export function looksLikeAlias(ref: string): boolean {
  const t = ref.trim()
  if (!t) return false
  if (/\p{Extended_Pictographic}/u.test(t)) return true
  const words = stripAccents(t).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean)
  return words.length >= 2 && words.length <= 3
}

/**
 * Resolve `ref` against the records. Several records can share an alias (aliases repeat across
 * sessions): the one with the latest activity wins. `activity` maps sessionId -> epoch ms; a
 * session without a known activity counts as 0 (never beats one that has it).
 */
export function resolveAliasToSession(
  ref: string,
  records: AliasRecord[],
  activity: Map<string, number>,
  maxAvailable = 8,
): AliasResolution {
  const act = (id: string): number => activity.get(id) ?? 0
  const byRecency = (a: AliasRecord, b: AliasRecord): number => act(b.sessionId) - act(a.sessionId)
  const matches = matchAliasRef(ref, records).slice().sort(byRecency)
  if (matches.length > 0) {
    const best = matches[0]!
    return { kind: 'ok', sessionId: best.sessionId, alias: best.alias, candidates: matches.length, cwd: best.cwd }
  }
  const seen = new Set<string>()
  const available: string[] = []
  for (const r of records.slice().sort(byRecency)) {
    const label = `${r.emoji} ${r.alias}`.trim()
    if (seen.has(r.alias)) continue
    seen.add(r.alias)
    available.push(label)
    if (available.length >= maxAvailable) break
  }
  return { kind: 'none', available }
}

/** Human message for an alias that resolves to nothing. */
export function formatUnknownAlias(ref: string, available: string[], command = '--resume'): string {
  const list = available.length > 0 ? available.join(', ') : '(ninguno registrado todavía)'
  return (
    `No hay ninguna sesión con el alias «${ref.trim()}». Alias recientes: ${list}.\n` +
    `Usa ${command} sin valor para el selector, o ${command} <session id>.`
  )
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/** Durable records plus the live sessions (registry pid -> alias joined with sessions/<pid>.json). */
export function loadAliasRecords(
  configDir: string,
  opts: { runtimeDir?: string; startTicks?: (pid: number) => string } = {},
): AliasRecord[] {
  const byId = new Map<string, AliasRecord>()
  for (const r of parseDurableAliases(readJson(join(configDir, DURABLE_ALIAS_FILE)))) byId.set(r.sessionId, r)
  for (const [pid, a] of readSessionAliases(opts)) {
    const info = readJson(join(configDir, 'sessions', `${pid}.json`)) as
      | { sessionId?: unknown; cwd?: unknown }
      | undefined
    const sid = typeof info?.sessionId === 'string' ? info.sessionId : ''
    if (!UUID_RE.test(sid)) continue
    const cwd = typeof info?.cwd === 'string' ? info.cwd : byId.get(sid)?.cwd
    byId.set(sid, { sessionId: sid, animal: a.animal, adjective: a.adjective, emoji: a.emoji, alias: a.alias, cwd })
  }
  return [...byId.values()]
}

/** sessionId -> mtime (ms) of its transcript, looked up across every project dir. */
export function sessionActivity(configDir: string, sessionIds: Iterable<string>): Map<string, number> {
  const wanted = new Set(sessionIds)
  const out = new Map<string, number>()
  let projects: string[] = []
  try {
    projects = readdirSync(join(configDir, 'projects'))
  } catch {
    return out
  }
  for (const p of projects) {
    for (const id of wanted) {
      try {
        const m = statSync(join(configDir, 'projects', p, `${id}.jsonl`)).mtimeMs
        if (m > (out.get(id) ?? 0)) out.set(id, m)
      } catch {
        // not in this project
      }
    }
  }
  return out
}

/** Full resolution from disk: records + activity + pure resolver. */
export function resolveResumeAlias(
  ref: string,
  configDir: string,
  opts: { runtimeDir?: string; startTicks?: (pid: number) => string } = {},
): AliasResolution {
  const all = loadAliasRecords(configDir, opts)
  const activity = sessionActivity(configDir, all.map(r => r.sessionId))
  // A record without a transcript on disk cannot be resumed: leave it out.
  const records = all.filter(r => activity.has(r.sessionId))
  return resolveAliasToSession(ref, records, activity)
}

/**
 * Keeps the user's `claude-models.json` current with the Anthropic models that
 * models.dev lists: adds the models it does not know yet (tier, version, window
 * and prices) and moves each family alias (`opus`, `sonnet`, `haiku`) forward to
 * the newest model of that family. Aliases only ever move forward; Fable models
 * are listed but never take an alias (they are a separate, pricier line).
 *
 * Pure: the caller reads and writes the files (scripts/refresh_models.ts).
 */

type Json = Record<string, unknown>

const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'] as const
type Family = (typeof FAMILIES)[number]
const ALIAS_FAMILIES = ['opus', 'sonnet', 'haiku'] as const

export type ParsedClaudeId = { family: Family; major: number; minor: number }

const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Pure: `claude-opus-5-6` → {opus, 5, 6}; dated, legacy or unknown ids → null. */
export function parseClaudeId(id: string): ParsedClaudeId | null {
  const m = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?$/.exec(id)
  if (!m) return null
  return { family: m[1] as Family, major: Number(m[2]), minor: m[3] ? Number(m[3]) : 0 }
}

const newer = (a: ParsedClaudeId, b: ParsedClaudeId) => a.major - b.major || a.minor - b.minor

function versionLabel(p: ParsedClaudeId, id: string): string {
  const base = /-\d+-\d+$/.test(id) ? `${p.major}.${p.minor}` : `${p.major}`
  return p.family === 'fable' ? `${base} Fable` : base
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** Pure: models.dev `knowledge` (`2026-10`) → `October 2026`, the format the system prompt uses. */
export function knowledgeLabel(v: unknown): string | undefined {
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})/.exec(v) : null
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined
  return m && month ? `${month} ${m[1]}` : undefined
}

/** Pure: one models.dev Anthropic entry in the shape `claude-models.json` reads. */
export function entryFromCatalog(id: string, raw: unknown): Json | null {
  const p = parseClaudeId(id)
  if (!p || !isRecord(raw)) return null
  const cost = isRecord(raw.cost) ? raw.cost : {}
  const limit = isRecord(raw.limit) ? raw.limit : {}
  const entry: Json = {
    tier: p.family === 'fable' ? 'opus' : p.family,
    version: versionLabel(p, id),
    apiId: id,
  }
  const cutoff = knowledgeLabel(raw.knowledge)
  if (cutoff) entry.knowledgeCutoff = cutoff
  if (typeof limit.context === 'number' && limit.context > 0) entry.contextWindow = limit.context
  if (typeof cost.input === 'number' && typeof cost.output === 'number') {
    const pricing: Json = { input: cost.input, output: cost.output }
    if (typeof cost.cache_write === 'number') pricing.cacheWrite = cost.cache_write
    if (typeof cost.cache_read === 'number') pricing.cacheRead = cost.cache_read
    entry.pricing = pricing
  }
  return entry
}

export type SyncResult = {
  /** The new user file content (unchanged object when nothing changed). */
  user: Json
  added: string[]
  aliases: { alias: string; from: string; to: string }[]
  changed: boolean
}

/**
 * Pure: merges the Anthropic models of models.dev into the user file.
 * `defaults` is the versioned `config/defaults/claude-models.json`; `user` the
 * current user file (null when missing); `catalogModels` is `anthropic.models`
 * of https://models.dev/api.json; `today` (YYYY-MM-DD) hides unreleased models.
 */
export function syncClaudeModels(defaults: Json, user: Json | null, catalogModels: unknown, today: string): SyncResult {
  const out: Json = user ? structuredClone(user) : {}
  const defModels = isRecord(defaults.models) ? defaults.models : {}
  const userModels: Json = isRecord(out.models) ? (out.models as Json) : {}
  const known = new Set([...Object.keys(defModels), ...Object.keys(userModels)])
  const added: string[] = []

  const catalog = isRecord(catalogModels) ? catalogModels : {}
  for (const [id, raw] of Object.entries(catalog)) {
    if (known.has(id)) continue
    const rel = isRecord(raw) && typeof raw.release_date === 'string' ? raw.release_date : ''
    if (rel && rel > today) continue
    const entry = entryFromCatalog(id, raw)
    if (!entry) continue
    userModels[id] = entry
    known.add(id)
    added.push(id)
  }
  if (added.length) out.models = userModels

  const defAliases = isRecord(defaults.aliases) ? defaults.aliases : {}
  const userAliases: Json = isRecord(out.aliases) ? (out.aliases as Json) : {}
  const aliases: SyncResult['aliases'] = []
  for (const fam of ALIAS_FAMILIES) {
    const current = String(userAliases[fam] ?? defAliases[fam] ?? '')
    const cur = parseClaudeId(current)
    let best: { id: string; p: ParsedClaudeId } | null = null
    for (const id of known) {
      const p = parseClaudeId(id)
      if (p?.family === fam && (!best || newer(p, best.p) > 0)) best = { id, p }
    }
    if (best && best.id !== current && (!cur || newer(best.p, cur) > 0)) {
      userAliases[fam] = best.id
      aliases.push({ alias: fam, from: current, to: best.id })
    }
  }
  if (aliases.length) out.aliases = userAliases

  const changed = added.length > 0 || aliases.length > 0
  return { user: changed ? out : user ?? {}, added: added.sort(), aliases, changed }
}

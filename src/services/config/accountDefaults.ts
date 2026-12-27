/**
 * Picks the default model of every EmberHarness account: the newest, most
 * capable one its backend offers. Run daily by scripts/refresh_models.ts.
 *
 *   - Claude accounts: the model the `opus` alias points at.
 *   - Flat-rate providers (models.dev lists them at zero cost, e.g. a coding
 *     plan): the newest full-size model with tool calling.
 *   - Ollama: the largest installed model with tool calling.
 *   - Providers billed per token: never changed, only suggested, so a new
 *     release cannot raise the bill on its own.
 *
 * Pure: the caller reads and writes the files and talks to Ollama.
 */

type Json = Record<string, unknown>
type StoredAccount = { kind?: string; provider?: string; model?: string }

export type LocalModel = {
  name: string
  capabilities: string[]
  /** Billions of parameters. */
  params: number
  /** The model declares its own num_ctx (Ollama's default window is too small for an agent). */
  hasContext: boolean
  modifiedAt: string
}

export type DefaultChange = { account: string; from: string | null; to: string }
export type DefaultsPlan = {
  changes: DefaultChange[]
  /** Newer models in accounts billed per token: reported, not applied. */
  suggestions: DefaultChange[]
  /** Accounts left alone and why. */
  skipped: { account: string; reason: string }[]
}

const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const LIGHT = /(^|[-_.:/])(flash|mini|nano|lite|air|small|fast|turbo|tiny)([-_.:/]|$)/i

/** Pure: newest released model with tool calling; reduced variants only count when there is nothing else. */
export function pickNewest(models: unknown, today: string): { id: string; paid: boolean } | null {
  const usable = Object.entries(isRecord(models) ? models : {}).flatMap(([id, raw]) => {
    if (!isRecord(raw) || raw.tool_call !== true || raw.status === 'deprecated') return []
    const date = typeof raw.release_date === 'string' ? raw.release_date : ''
    if (!date || date > today) return []
    const cost = isRecord(raw.cost) ? raw.cost : {}
    // Unknown price counts as paid: never risk spending on a guess.
    return [{ id, date, paid: cost.input !== 0 || cost.output !== 0 }]
  })
  const full = usable.filter(m => !LIGHT.test(m.id))
  const best = (full.length ? full : usable).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))[0]
  return best ? { id: best.id, paid: best.paid } : null
}

/** Pure: largest installed model with tool calling; one with its own context window goes first. */
export function pickLocal(models: LocalModel[]): string | null {
  const best = models
    .filter(m => m.capabilities.includes('tools'))
    .sort(
      (a, b) =>
        Number(b.hasContext) - Number(a.hasContext) || b.params - a.params || b.modifiedAt.localeCompare(a.modifiedAt),
    )[0]
  return best?.name ?? null
}

/** Pure: Ollama's `parameter_size` (`8.5B`, `700M`) in billions; unknown → 0. */
export function parseParams(size: unknown): number {
  const m = typeof size === 'string' ? /^([\d.]+)\s*([MB])$/i.exec(size) : null
  if (!m) return 0
  return Number(m[1]) / (m[2]!.toUpperCase() === 'M' ? 1000 : 1)
}

/** Pure: what to change. `local` is null when Ollama did not answer. */
export function planDefaults(input: {
  accounts: Record<string, StoredAccount>
  catalog: Json
  opus: string
  settingsModel: string | null
  local: LocalModel[] | null
  today: string
}): DefaultsPlan {
  const plan: DefaultsPlan = { changes: [], suggestions: [], skipped: [] }
  // Every Claude account opens with settings.model; `claude` stores no model of its own.
  if (input.settingsModel !== input.opus) {
    plan.changes.push({ account: 'claude', from: input.settingsModel, to: input.opus })
  }
  for (const [account, stored] of Object.entries(input.accounts)) {
    if (account === 'claude') continue
    const from = stored.model ?? null
    if (stored.kind === 'anthropic') {
      if (from !== input.opus) plan.changes.push({ account, from, to: input.opus })
      continue
    }
    const provider = stored.provider ?? account
    if (provider === 'ollama') {
      const to = input.local && pickLocal(input.local)
      if (!to) plan.skipped.push({ account, reason: input.local ? 'sin modelos con tools' : 'Ollama no responde' })
      else if (to !== from) plan.changes.push({ account, from, to })
      continue
    }
    const entry = input.catalog[provider]
    const best = pickNewest(isRecord(entry) ? entry.models : undefined, input.today)
    if (!best) plan.skipped.push({ account, reason: `${provider} sin modelos en models.dev` })
    else if (best.id === from) continue
    else (best.paid ? plan.suggestions : plan.changes).push({ account, from, to: best.id })
  }
  return plan
}

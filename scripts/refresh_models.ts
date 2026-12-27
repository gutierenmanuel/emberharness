/**
 * Refreshes the model lists of EmberHarness, for the daily Dage DAG
 * `ember-models-daily` (it can also be run by hand):
 *
 *   bun run scripts/refresh_models.ts [config_dir ...]
 *
 * For each config dir (default: $CLAUDE_CONFIG_DIR or ~/.fnharness):
 *   1. models.json: the models.dev catalog cache (OpenAI-compatible providers),
 *      rewritten now regardless of its 24 h TTL.
 *   2. claude-models.json: new Anthropic models added and the opus/sonnet/haiku
 *      aliases moved to the newest model (claudeModelsSync.ts).
 *
 *   3. accounts.json and settings.json: each account's default model moved to
 *      the newest, most capable one it offers (accountDefaults.ts). Accounts
 *      billed per token are only reported under `suggestions`. Skipped for a
 *      dir without accounts.json.
 *
 * `--dry-run` prints the default-model changes without applying step 3.
 *
 * The model lists hot-reload; new defaults apply to sessions opened afterwards.
 * Prints one JSON line with the summary; exits 1 when models.dev cannot be
 * fetched (the old files stay as they were).
 */
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import defaults from '../src/config/defaults/claude-models.json'
import { DEFAULT_CATALOG_URL, writeCatalogCache } from '../src/services/api/openai-compat/catalogStore.ts'
import { parseParams, planDefaults, type DefaultsPlan, type LocalModel } from '../src/services/config/accountDefaults.ts'
import { syncClaudeModels } from '../src/services/config/claudeModelsSync.ts'

const url = process.env.FNHARNESS_MODELS_URL || DEFAULT_CATALOG_URL
const dryRun = process.argv.includes('--dry-run')
const dirs = process.argv.slice(2).filter(a => a !== '--dry-run')
if (dirs.length === 0) dirs.push(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.fnharness'))

const readJson = (file: string): Record<string, any> => JSON.parse(readFileSync(file, 'utf8'))

/** Re-reads the file right before replacing it, so a change made meanwhile by a session is kept. */
function editJson(file: string, edit: (j: Record<string, any>) => void): void {
  const j = readJson(file)
  edit(j)
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(j, null, 2) + '\n', { mode: statSync(file).mode & 0o777 })
  renameSync(tmp, file)
}

/** Installed Ollama models, or null when the server does not answer. */
async function ollamaModels(baseUrl = 'http://127.0.0.1:11434'): Promise<LocalModel[] | null> {
  const get = async (path: string, body?: unknown): Promise<any> => {
    const res = await fetch(baseUrl + path, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  }
  try {
    const { models } = await get('/api/tags')
    return await Promise.all(
      models.map(async (m: any): Promise<LocalModel> => {
        const show = await get('/api/show', { model: m.name })
        return {
          name: m.name,
          capabilities: show.capabilities ?? [],
          params: parseParams(m.details?.parameter_size),
          hasContext: /^num_ctx\s/m.test(show.parameters ?? ''),
          modifiedAt: m.modified_at ?? '',
        }
      }),
    )
  } catch {
    return null
  }
}

async function updateDefaults(dir: string, opus: string): Promise<DefaultsPlan | undefined> {
  const accountsFile = join(dir, 'accounts.json')
  const settingsFile = join(dir, 'settings.json')
  if (!existsSync(accountsFile) || !existsSync(settingsFile)) return undefined
  const accounts = readJson(accountsFile).accounts ?? {}
  const local = 'ollama' in accounts ? await ollamaModels() : null
  const settingsModel = readJson(settingsFile).model ?? null
  const plan = planDefaults({ accounts, catalog: raw, opus, settingsModel, local, today })
  if (dryRun) return plan
  const claude = plan.changes.find(c => c.account === 'claude')
  if (claude) editJson(settingsFile, j => void (j.model = claude.to))
  const rest = plan.changes.filter(c => c.account !== 'claude')
  if (rest.length) {
    editJson(accountsFile, j => {
      for (const c of rest) if (j.accounts?.[c.account]) j.accounts[c.account].model = c.to
    })
  }
  return plan
}

let raw: Record<string, any>
try {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  raw = (await res.json()) as Record<string, any>
} catch (err) {
  console.error(`refresh_models: no se pudo descargar ${url}: ${err}`)
  process.exit(1)
}

const today = new Date().toISOString().slice(0, 10)
const summary: Record<string, unknown>[] = []
for (const dir of dirs) {
  if (!existsSync(dir)) {
    summary.push({ dir, skipped: 'no existe' })
    continue
  }
  const providers = writeCatalogCache(join(dir, 'models.json'), raw)

  const file = join(dir, 'claude-models.json')
  let user: Record<string, unknown> | null = null
  if (existsSync(file)) {
    try {
      user = JSON.parse(readFileSync(file, 'utf8'))
    } catch (err) {
      summary.push({ dir, providers, error: `claude-models.json invalido, no se toca: ${err}` })
      continue
    }
  }
  const r = syncClaudeModels(defaults as Record<string, unknown>, user, raw.anthropic?.models, today)
  if (r.changed) {
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(r.user, null, 2) + '\n')
    renameSync(tmp, file)
  }
  const opus = String((r.user.aliases as any)?.opus ?? defaults.aliases.opus)
  const entry = { dir, providers, claude_added: r.added, aliases: r.aliases }
  try {
    summary.push({ ...entry, defaults: await updateDefaults(dir, opus) })
  } catch (err) {
    summary.push({ ...entry, error: `predeterminados sin tocar: ${err}` })
    process.exitCode = 1
  }
}

console.log(JSON.stringify({ ok: !process.exitCode, dryRun, url, today, dirs: summary }))

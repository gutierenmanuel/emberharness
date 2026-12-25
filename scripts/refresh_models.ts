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
 * Both files hot-reload, so running sessions pick the change up without a
 * restart. Prints one JSON line with the summary; exits 1 when models.dev
 * cannot be fetched (the old files stay as they were).
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import defaults from '../src/config/defaults/claude-models.json'
import { DEFAULT_CATALOG_URL, writeCatalogCache } from '../src/services/api/openai-compat/catalogStore.ts'
import { syncClaudeModels } from '../src/services/config/claudeModelsSync.ts'

const url = process.env.FNHARNESS_MODELS_URL || DEFAULT_CATALOG_URL
const dirs = process.argv.slice(2)
if (dirs.length === 0) dirs.push(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.fnharness'))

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
  summary.push({ dir, providers, claude_added: r.added, aliases: r.aliases })
}

console.log(JSON.stringify({ ok: true, url, today, dirs: summary }))

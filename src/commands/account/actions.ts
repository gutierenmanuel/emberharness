/**
 * Side-effecting actions behind /account. Kept out of the JSX file so the
 * command's behaviour can be tested without rendering anything.
 */

import {
  CLAUDE_ACCOUNT_ID,
  accountsFilePath,
  isAnthropicAccount,
  isLocalUrl,
  listAccounts,
  loadStore,
  probeBackend,
  profileForAccount,
  saveStore,
  startupSource,
  withDefault,
  type Account,
} from '../../services/api/openai-compat/accounts.js'
import { findProvider, usableProviders, type Catalog } from '../../services/api/openai-compat/catalog.js'
import { loadCatalog } from '../../services/api/openai-compat/catalogStore.js'
import { signInWithChatgpt, signOutChatgpt } from '../../services/accounts/chatgptAuth.js'
import { getProviderPresets } from '../../services/config/providers.js'
import {
  MultimodelConfigError,
  getMultimodelProfile,
  setActiveProfile,
} from '../../services/api/openai-compat/profiles.js'

export type ActionResult = {
  message: string
  /** Set when the session's model must change (null = harness default). */
  model?: string | null
}

export function activeAccountId(env = process.env): string {
  return env.FNHARNESS_ACCOUNT ?? CLAUDE_ACCOUNT_ID
}

/** Accounts plus, for local backends, whether the server answers right now. */
export async function accountsWithStatus(
  env = process.env,
): Promise<Array<Account & { online?: boolean }>> {
  const accounts = listAccounts(loadStore(accountsFilePath(env)), env)
  return Promise.all(
    accounts.map(async a =>
      a.ready && isLocalUrl(a.baseUrl)
        ? { ...a, online: await probeBackend(a.baseUrl!) }
        : a,
    ),
  )
}

export function formatAccountLine(
  a: Account & { online?: boolean },
  activeId: string,
  defaultId?: string,
): string {
  const mark = a.id === activeId ? '●' : ' '
  const state = !a.ready ? '✗' : a.online === false ? '○ apagado' : '✓'
  const def = a.id === defaultId ? ' [predeterminada]' : ''
  return `${mark} ${a.id.padEnd(11)} ${state.padEnd(9)} ${a.label} — ${a.detail}${def}`
}

/**
 * `/account default <id|last> [modelo]`: fixes the account new sessions open
 * with (and, optionally, its model); `last` (or `none`) goes back to "last used".
 */
export function setDefaultAccount(
  id: string,
  model: string | undefined,
  env = process.env,
): ActionResult {
  const path = accountsFilePath(env)
  let store = loadStore(path)
  if (id === 'last' || id === 'none') {
    saveStore(withDefault(store, null), path)
    return { message: 'Sin cuenta predeterminada: fnharness abrirá con la última cuenta usada.' }
  }
  store = withDefault(store, id)
  if (model && id !== CLAUDE_ACCOUNT_ID) store.accounts[id] = { ...store.accounts[id], model }
  // Fail now (missing key, ...) instead of at the next launch.
  const profile = profileForAccount(id, store, env)
  saveStore(store, path)
  const modelPart = profile ? ` · modelo ${profile.model}` : model && id !== CLAUDE_ACCOUNT_ID ? ` · modelo ${model}` : ''
  return {
    message: `Cuenta predeterminada: ${profile?.label ?? store.accounts[id]?.label ?? 'Claude (Anthropic)'} (${id})${modelPart}. Se usa al abrir fnharness salvo --account.`,
  }
}

/** Where the next launch will get its account from, one line for `/account list`. */
export function startupSummary(env = process.env): string {
  const store = loadStore(accountsFilePath(env))
  const src = startupSource(store, { ...env, CLAUDE_MULTIMODEL_ACCOUNT: undefined })
  if (src === 'default') return `Al abrir: ${store.default} (predeterminada; /account default last para usar la última)`
  return `Al abrir: ${store.active ?? CLAUDE_ACCOUNT_ID} (última usada; /account default <id> para fijar una)`
}

export function switchAccount(
  id: string,
  model: string | undefined,
  env = process.env,
): ActionResult {
  const path = accountsFilePath(env)
  const store = loadStore(path)
  if (model && id !== CLAUDE_ACCOUNT_ID) {
    store.accounts[id] = { ...store.accounts[id], model }
  }
  const previous = activeAccountId(env)
  const profile = profileForAccount(id, store, env)
  setActiveProfile(profile, id, env)
  saveStore({ ...store, active: id }, path)

  if (profile) {
    return {
      message: `Cuenta activa: ${profile.label} (${id}) · modelo ${profile.model} · ${profile.baseUrl}`,
      model: profile.model,
    }
  }
  // A Claude account: its own OAuth login (accounts/<id>/), or the root one for `claude`.
  const label = store.accounts[id]?.label ?? 'Claude (Anthropic)'
  env.FNHARNESS_ACCOUNT_LABEL = label
  if (env === process.env) {
    const wasClaude = isAnthropicAccount(previous, store) ? previous : null
    void import('../../services/accounts/switchAnthropic.js').then(m => m.afterAnthropicSessionSwitch(id, wasClaude))
  }
  const remembered = id === CLAUDE_ACCOUNT_ID ? null : (store.accounts[id]?.model ?? null)
  const loginHint =
    id === CLAUDE_ACCOUNT_ID
      ? 'Si no has iniciado sesión en fnharness, usa /login.'
      : `Si no tiene sesión iniciada, usa /account add claude ${id}.`
  return {
    message: `Cuenta activa: ${label} (${id}). ${loginHint}`,
    model: remembered,
  }
}

/**
 * switchAccount wrapped with the PreModelSwitch / PostModelSwitch hooks: a Pre
 * hook can refuse the switch (nothing changes), a Post hook runs afterwards.
 */
export async function switchAccountWithHooks(
  id: string,
  model: string | undefined,
  env = process.env,
): Promise<ActionResult> {
  const { executePostModelSwitchHooks, executePreModelSwitchHooks } = await import('../../utils/hooks.js')
  const { blockedSwitchMessage } = await import('../model/switchGuard.js')
  const fromAccount = activeAccountId(env)
  const fromModel = getMultimodelProfile()?.model ?? fromAccount
  let toModel = model ?? id
  try {
    const store = loadStore(accountsFilePath(env))
    if (model && id !== CLAUDE_ACCOUNT_ID) store.accounts[id] = { ...store.accounts[id], model }
    toModel = profileForAccount(id, store, env)?.model ?? model ?? id
  } catch {
    // switchAccount below reports the configuration error.
  }
  const info = { fromModel, toModel, requestedModel: model ?? id, source: 'command' as const, fromAccount, toAccount: id }
  const d = await executePreModelSwitchHooks(info)
  if (d.decision !== 'allow') return { message: blockedSwitchMessage(d.decision, d.reason) }
  const result = switchAccount(id, model, env)
  void executePostModelSwitchHooks({ ...info, toModel: result.model ?? toModel })
  return result
}

/**
 * Persists a model picked with /model for the active account, exactly like
 * `/account <id> <modelo>`. No-op on the Claude account.
 */
export function persistModelForActiveAccount(model: string | null, env = process.env): void {
  const id = activeAccountId(env)
  if (!model || id === CLAUDE_ACCOUNT_ID) return
  try {
    const path = accountsFilePath(env)
    const store = loadStore(path)
    if (isAnthropicAccount(id, store)) {
      // Another Claude account: just remember the model, the session stays as it is.
      store.accounts[id] = { ...store.accounts[id], model }
      saveStore(store, path)
      return
    }
    switchAccount(id, model, env)
  } catch {
    // Keep the in-session choice even if the account file cannot be written.
  }
}

export function setKey(id: string, apiKey: string, env = process.env): ActionResult {
  if (!(id in getProviderPresets()) && !loadStore(accountsFilePath(env)).accounts[id]) {
    throw new MultimodelConfigError(`Unknown account "${id}"`)
  }
  if (isAnthropicAccount(id, loadStore(accountsFilePath(env)))) {
    throw new MultimodelConfigError(`${id} es una cuenta Claude: inicia sesión con /account add claude ${id}, no con una clave.`)
  }
  const path = accountsFilePath(env)
  const store = loadStore(path)
  store.accounts[id] = { ...store.accounts[id], apiKey }
  saveStore(store, path)
  return { message: `Clave guardada para ${id} en ${path} (modo 0600).` }
}

/**
 * `add <id> <baseUrl> [modelo]` creates a custom OpenAI-compatible account;
 * `add <proveedor-del-catalogo> [id] [modelo]` creates one from the models.dev
 * catalog without asking for the URL.
 */
export function addAccount(
  first: string,
  second: string | undefined,
  third: string | undefined,
  env = process.env,
  catalog: Catalog = loadCatalog(),
): ActionResult {
  if (second && /^https?:\/\//.test(second)) return addCustomAccount(first, second, third, env)

  const provider = findProvider(catalog, first)
  if (!provider) {
    throw new MultimodelConfigError(
      `"${first}" no está en el catálogo (mira /account catalog) y no es una URL: usa /account add <id> <baseUrl> [modelo]`,
    )
  }
  if (provider.kind !== 'openai' || !provider.baseUrl) {
    const why = provider.kind === 'anthropic' ? 'habla el protocolo de Anthropic' : 'usa un SDK o credenciales propias'
    throw new MultimodelConfigError(`${provider.name} (${provider.id}) ${why}; fnharness aún solo sabe hablar OpenAI-compatible.`)
  }
  if (first in getProviderPresets()) {
    throw new MultimodelConfigError(`"${first}" ya es una cuenta integrada: actívala con /account ${first}.`)
  }
  const id = second ?? provider.id
  if (id === CLAUDE_ACCOUNT_ID || id in getProviderPresets()) {
    throw new MultimodelConfigError(`"${id}" is a built-in account name`)
  }
  const path = accountsFilePath(env)
  const store = loadStore(path)
  store.accounts[id] = { provider: provider.id, label: provider.name, model: third }
  saveStore(store, path)
  const keyHint = provider.env[0] ? `Pon la clave con /account key ${id} <apikey> o ${provider.env[0]}.` : ''
  return {
    message: `Cuenta ${id} añadida (${provider.name}, ${provider.baseUrl}, ${provider.models.length} modelos). ${keyHint} Actívala con /account ${id}.`,
  }
}

function addCustomAccount(
  id: string,
  baseUrl: string,
  model: string | undefined,
  env = process.env,
): ActionResult {
  if (id === CLAUDE_ACCOUNT_ID || id in getProviderPresets()) {
    throw new MultimodelConfigError(`"${id}" is a built-in account name`)
  }
  const path = accountsFilePath(env)
  const store = loadStore(path)
  store.accounts[id] = { provider: 'custom', baseUrl, model, label: id }
  saveStore(store, path)
  return { message: `Cuenta ${id} añadida (${baseUrl}). Actívala con /account ${id}.` }
}

/** Pure: lines for `/account catalog [texto]`. */
export function catalogLines(catalog: Catalog, filter = ''): string[] {
  const q = filter.trim().toLowerCase()
  const match = (p: { id: string; name: string }) => !q || p.id.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)
  const usable = usableProviders(catalog).filter(match)
  const others = Object.values(catalog).filter(p => !usable.includes(p) && match(p) && !(p.kind === 'openai' && p.baseUrl))
  const lines = usable.map(
    p => `${p.id.padEnd(24)} ${String(p.models.length).padStart(4)} modelos  ${p.name}${p.id in getProviderPresets() ? '  (cuenta integrada)' : ''}`,
  )
  lines.unshift(`Catálogo models.dev: ${usable.length} proveedores OpenAI-compatibles. Alta: /account add <proveedor> [id] [modelo]`)
  if (others.length) lines.push(`(${others.length} más con otro protocolo, no usables aún${q ? '' : '; filtra con /account catalog <texto>'})`)
  return lines
}

export function removeAccount(id: string, env = process.env): ActionResult {
  const path = accountsFilePath(env)
  const store = loadStore(path)
  if (!(id in store.accounts)) {
    return { message: `No hay datos guardados para ${id}.` }
  }
  if (isAnthropicAccount(id, store)) {
    throw new MultimodelConfigError(`${id} es una cuenta Claude: se quita con /logout ${id} (borra también sus credenciales).`)
  }
  delete store.accounts[id]
  if (store.active === id) store.active = CLAUDE_ACCOUNT_ID
  if (store.default === id) delete store.default
  saveStore(store, path)
  return { message: `Datos de ${id} eliminados.` }
}

/**
 * `/account add chatgpt`: sign-in with the browser, so the account spends the
 * person's ChatGPT plan. `onManualUrl` gets the page when no browser opens.
 */
export async function addChatgptAccount(onManualUrl: (url: string) => void, signal?: AbortSignal): Promise<ActionResult> {
  const { openBrowser } = await import('../../utils/browser.js')
  const { email } = await signInWithChatgpt({
    signal,
    onUrl: url => void openBrowser(url).then(opened => opened || onManualUrl(url)),
  })
  return {
    message: `Sesión de ChatGPT iniciada${email ? ` (${email})` : ''}. Úsala con /account chatgpt, emberh --account chatgpt o en un agente con chatgpt:<modelo>.`,
  }
}

/** `/account remove chatgpt`: closes the session at OpenAI and forgets it here. */
export async function removeChatgptAccount(env = process.env): Promise<ActionResult> {
  const revoked = await signOutChatgpt(env)
  removeAccount('chatgpt', env)
  return {
    message: revoked
      ? 'Sesión de ChatGPT cerrada.'
      : 'Sesión de ChatGPT borrada de este equipo, pero OpenAI no confirmó el cierre: desconecta EmberHarness en los ajustes de ChatGPT.',
  }
}

export function currentSummary(): string {
  const p = getMultimodelProfile()
  return p ? `${p.label} · ${p.model}` : 'Claude (Anthropic)'
}

/** One row of the interactive /account picker. */
export type PickerEntry =
  | { kind: 'account'; id: string; label: string; detail: string; ready: boolean; online?: boolean }
  | { kind: 'preset'; id: string; label: string; keyEnv?: string }
  | { kind: 'catalog'; id: string; label: string; modelCount: number; keyEnv?: string }

export type PickerSections = { active: PickerEntry[]; add: PickerEntry[] }

/**
 * Pure: splits accounts + catalog into the two picker sections.
 *  - active: Claude, ready presets, saved accounts (also those still missing a key) and local servers.
 *  - add: built-in presets that still lack a key, then catalog providers not yet saved
 *    (most models first, ties alphabetical). `query` filters the add section by id or name.
 */
export function buildPickerSections(
  accounts: Array<Account & { online?: boolean }>,
  catalog: Catalog,
  query = '',
  stored: Record<string, unknown> = {},
): PickerSections {
  const q = query.trim().toLowerCase()
  const match = (id: string, name: string) => !q || id.toLowerCase().includes(q) || name.toLowerCase().includes(q)

  const active: PickerEntry[] = []
  const add: PickerEntry[] = []
  for (const a of accounts) {
    if (a.ready || !(a.id in getProviderPresets())) {
      active.push({ kind: 'account', id: a.id, label: a.label, detail: a.detail, ready: a.ready, online: a.online })
    } else if (match(a.id, a.label)) {
      add.push({ kind: 'preset', id: a.id, label: a.label, keyEnv: getProviderPresets()[a.id]?.apiKeyEnv })
    }
  }
  const taken = new Set(accounts.map(a => a.id))
  for (const id of Object.keys(stored)) taken.add(id)
  for (const p of usableProviders(catalog)) {
    if (taken.has(p.id) || p.id in getProviderPresets() || !match(p.id, p.name)) continue
    add.push({ kind: 'catalog', id: p.id, label: p.name, modelCount: p.models.length, keyEnv: p.env[0] })
  }
  return { active, add }
}

/** Env/key hint shown after picking a preset that has no key yet. */
export function presetKeyHint(id: string): string {
  const env = getProviderPresets()[id]?.apiKeyEnv
  return `${getProviderPresets()[id]?.label ?? id} necesita clave: /account key ${id} <apikey>${env ? ` o la variable ${env}` : ''}.`
}

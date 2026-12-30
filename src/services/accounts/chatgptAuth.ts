/**
 * "Sign in with ChatGPT" for the `chatgpt` account: OpenAI's official OAuth flow
 * for locally run tools, which lets requests spend the person's ChatGPT plan
 * (developers.openai.com/siwc/token-sharing-open-source).
 *
 * EmberHarness registers as its own client in the first sign-in and only talks
 * to the public Responses API. It shares nothing with the old Codex login
 * (services/oauth/codex-client.ts), which is global: once stored it takes over
 * every Claude session. Credentials live in `<config>/chatgpt-auth.json` (0600).
 */

import { createPublicKey, randomUUID, verify } from 'crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { dirname } from 'path'
import { lock } from '../../utils/lockfile.js'
import { configFilePath } from '../config/hotJson.js'
import { generateCodeChallenge, generateCodeVerifier, generateState } from '../oauth/crypto.js'

const ISSUER = 'https://auth.openai.com'
const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`
const REVOKE_URL = `${ISSUER}/api/accounts/oauth/revoke`
const JWKS_URL = `${ISSUER}/.well-known/jwks.json`
const RESOURCE = 'https://api.openai.com/v1'
/** The scope that allows spending the plan; being signed in is not enough. */
const PLAN_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`
/** Entry point of a first registration. The callback returns the real client id. */
const REGISTRATION_CLIENT = 'dynamic_agent_client'
const AGENT_NAME = 'EmberHarness'
const CALLBACK_PATH = '/auth/callback'
const CALLBACK_PORT = 1455
const SIGN_IN_TIMEOUT_MS = 10 * 60_000
const HTTP_TIMEOUT_MS = 30_000
const REFRESH_MARGIN_MS = 5 * 60_000
/** Refresh errors after which the session is gone and only a new sign-in helps. */
const DEAD_SESSION = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
])

type Env = Record<string, string | undefined>

export type ChatgptAuth = {
  /** Opaque id of this machine, chosen once and reused in every sign-in. */
  hostId: string
  /** Client id OpenAI issued to this registration. */
  clientId?: string
  subject?: string
  email?: string
  idToken?: string
  accessToken?: string
  refreshToken?: string
  scopes?: string[]
  /** Epoch ms at which the access token expires. */
  expiresAt?: number
}

export class ChatgptAuthError extends Error {}

class TokenError extends Error {
  constructor(readonly code: string, detail: string) {
    super(`OpenAI rechazó la sesión (${code}): ${detail}`)
  }
}

export const NO_SESSION =
  'La cuenta chatgpt no tiene sesión iniciada: abre emberh con otra cuenta (emberh --account claude) y usa /account add chatgpt'

// ── credentials file ────────────────────────────────────────────────────

export function chatgptAuthPath(env: Env = process.env): string {
  return configFilePath('chatgpt-auth.json', env)
}

export function loadChatgptAuth(env: Env = process.env): ChatgptAuth | null {
  try {
    const raw = JSON.parse(readFileSync(chatgptAuthPath(env), 'utf8'))
    return typeof raw?.hostId === 'string' ? raw : null
  } catch {
    return null
  }
}

function saveChatgptAuth(auth: ChatgptAuth, env: Env): void {
  const path = chatgptAuthPath(env)
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(auth, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, path)
}

/** Is there a session allowed to spend the plan? Its access token may still need a refresh. */
export function hasChatgptSession(env: Env = process.env): boolean {
  const auth = loadChatgptAuth(env)
  return !!auth?.refreshToken && !!auth.scopes?.includes(PLAN_SCOPE)
}

// ── pure steps of the flow ──────────────────────────────────────────────

type Attempt = { redirectUri: string; state: string; nonce: string; verifier: string }

/** Pure: the page to open. A saved registration is reused; without one, this sign-in creates it. */
export function authorizeUrl(auth: ChatgptAuth, attempt: Attempt): string {
  const registered = auth.clientId !== undefined
  const params: Record<string, string | undefined> = {
    client_id: auth.clientId ?? REGISTRATION_CLIENT,
    agent_name_hint: registered ? undefined : AGENT_NAME,
    ext_agent_host_id: auth.hostId,
    id_token_hint: registered ? auth.idToken : undefined,
    login_hint: registered ? auth.email : undefined,
    response_type: 'code',
    redirect_uri: attempt.redirectUri,
    scope: SCOPES,
    resource: RESOURCE,
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge_method: 'S256',
    code_challenge: generateCodeChallenge(attempt.verifier),
  }
  const query = Object.entries(params)
    .filter((e): e is [string, string] => !!e[1])
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
  return `${AUTHORIZE_URL}?${query.join('&')}`
}

/** Pure: code and client id out of the callback. `registered` is the id already saved, if any. */
export function readCallback(q: URLSearchParams, registered?: string): { code: string; clientId: string } {
  const error = q.get('error')
  if (error === 'access_denied') throw new ChatgptAuthError('Permiso rechazado en ChatGPT; no se ha guardado nada.')
  if (error) throw new ChatgptAuthError(`ChatGPT devolvió «${error}»: ${q.get('error_description') ?? 'sin detalle'}`)
  const issued = q.get('client_id')
  if (registered && issued && issued !== registered) {
    throw new ChatgptAuthError('ChatGPT respondió con un registro distinto del guardado; no se ha cambiado nada.')
  }
  const clientId = registered ?? issued
  const code = q.get('code')
  if (!code || !clientId || clientId === REGISTRATION_CLIENT) {
    throw new ChatgptAuthError('Registro incompleto: ChatGPT no devolvió el código o el identificador.')
  }
  return { code, clientId }
}

type Jwk = { kid?: string; [k: string]: unknown }

/** Pure: checks signature, issuer, audience, expiry and nonce of an ID token; throws if any fails. */
export function verifyIdToken(
  token: string,
  expected: { clientId: string; nonce: string },
  keys: Jwk[],
  now = Date.now(),
): { subject: string; email?: string } {
  const [head = '', body = '', signature = ''] = token.split('.')
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8') || '{}')
  const header = decode(head)
  const claims = decode(body)
  const jwk = keys.find(k => k.kid === header.kid)
  const signed =
    header.alg === 'RS256' &&
    jwk !== undefined &&
    verify(
      'RSA-SHA256',
      Buffer.from(`${head}.${body}`),
      createPublicKey({ key: jwk as never, format: 'jwk' }),
      Buffer.from(signature, 'base64url'),
    )
  if (
    !signed ||
    claims.iss !== ISSUER ||
    ![claims.aud].flat().includes(expected.clientId) ||
    !(claims.exp * 1000 > now) ||
    claims.nonce !== expected.nonce ||
    typeof claims.sub !== 'string'
  ) {
    throw new ChatgptAuthError('No se pudo verificar la identidad que devolvió ChatGPT; no se ha guardado nada.')
  }
  return { subject: claims.sub, email: typeof claims.email === 'string' ? claims.email : undefined }
}

// ── HTTP ────────────────────────────────────────────────────────────────

type TokenResponse = {
  access_token: string
  refresh_token?: string
  id_token?: string
  expires_in?: number
  scope?: string
}

function postForm(url: string, body: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  })
}

async function postToken(body: Record<string, string>): Promise<TokenResponse> {
  const res = await postForm(TOKEN_URL, { ...body, resource: RESOURCE })
  const data = (await res.json().catch(() => ({}))) as Record<string, any>
  if (!res.ok || !data.access_token) {
    const code = typeof data.error === 'string' ? data.error : (data.error?.code ?? `HTTP ${res.status}`)
    throw new TokenError(code, data.error_description ?? data.error?.message ?? 'sin detalle')
  }
  return data as TokenResponse
}

function tokenFields(t: TokenResponse, previous?: ChatgptAuth) {
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? previous?.refreshToken,
    idToken: t.id_token ?? previous?.idToken,
    scopes: t.scope?.split(' ') ?? previous?.scopes ?? [],
    expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000,
  }
}

/** Loopback server that receives the browser back. Requests without this attempt's `state` are ignored. */
async function listenForCallback(state: string, signal?: AbortSignal) {
  let resolve!: (q: URLSearchParams) => void
  let reject!: (err: Error) => void
  const params = new Promise<URLSearchParams>((ok, ko) => {
    resolve = ok
    reject = ko
  })
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const ours = url.pathname === CALLBACK_PATH && url.searchParams.get('state') === state
    res.writeHead(ours ? 200 : 404, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' })
    res.end(ours ? 'Ya puedes cerrar esta pestaña y volver a emberh.' : 'Not found')
    if (ours) resolve(url.searchParams)
  })
  const listen = (port: number) =>
    new Promise<void>((ok, ko) => {
      server.once('error', ko)
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', ko)
        ok()
      })
    })
  await listen(CALLBACK_PORT).catch(() => listen(0))

  const timer = setTimeout(() => reject(new ChatgptAuthError('Se acabó el tiempo para entrar en ChatGPT.')), SIGN_IN_TIMEOUT_MS)
  const onAbort = () => reject(new ChatgptAuthError('Inicio de sesión cancelado.'))
  signal?.addEventListener('abort', onAbort, { once: true })
  return {
    redirectUri: `http://127.0.0.1:${(server.address() as AddressInfo).port}${CALLBACK_PATH}`,
    params,
    close() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      server.close()
    },
  }
}

// ── session ─────────────────────────────────────────────────────────────

/** Runs the whole sign-in. `onUrl` gets the page the person has to open. */
export async function signInWithChatgpt(opts: {
  onUrl: (url: string) => void
  signal?: AbortSignal
  env?: Env
}): Promise<ChatgptAuth> {
  const env = opts.env ?? process.env
  const saved = loadChatgptAuth(env) ?? { hostId: `urn:uuid:${randomUUID()}` }
  // The host id must be persisted before the first sign-in.
  saveChatgptAuth(saved, env)

  const state = generateState()
  const nonce = generateState()
  const verifier = generateCodeVerifier()
  const callback = await listenForCallback(state, opts.signal)
  try {
    const { redirectUri } = callback
    opts.onUrl(authorizeUrl(saved, { redirectUri, state, nonce, verifier }))
    const { code, clientId } = readCallback(await callback.params, saved.clientId)
    const tokens = await postToken({
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    })
    const jwks = (await (await fetch(JWKS_URL, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })).json()) as { keys: Jwk[] }
    const who = verifyIdToken(tokens.id_token ?? '', { clientId, nonce }, jwks.keys)
    if (saved.subject && saved.subject !== who.subject) {
      throw new ChatgptAuthError('Es otra cuenta de ChatGPT. Para cambiar de cuenta, usa antes /account remove chatgpt.')
    }
    const auth = { hostId: saved.hostId, clientId, ...who, ...tokenFields(tokens) }
    saveChatgptAuth(auth, env)
    if (!auth.scopes.includes(PLAN_SCOPE)) {
      throw new ChatgptAuthError('Has entrado, pero sin permiso para usar tu plan. Repite /account add chatgpt y acéptalo.')
    }
    return auth
  } finally {
    callback.close()
  }
}

const isFresh = (auth: ChatgptAuth): boolean => !!auth.accessToken && (auth.expiresAt ?? 0) - Date.now() > REFRESH_MARGIN_MS

let refreshing: Promise<string> | null = null

/** A valid access token, refreshed when it is about to expire. */
export async function chatgptAccessToken(env: Env = process.env): Promise<string> {
  const auth = loadChatgptAuth(env)
  if (!auth?.refreshToken) throw new ChatgptAuthError(NO_SESSION)
  if (isFresh(auth)) return auth.accessToken!
  refreshing ??= refresh(env).finally(() => {
    refreshing = null
  })
  return refreshing
}

async function refresh(env: Env): Promise<string> {
  // The refresh token rotates: two sessions spending the same one would kill the login.
  const release = await lock(chatgptAuthPath(env), {
    retries: { retries: 40, minTimeout: 100, maxTimeout: 1000 },
    stale: HTTP_TIMEOUT_MS + 10_000,
  })
  try {
    const auth = loadChatgptAuth(env)
    if (!auth?.refreshToken || !auth.clientId) throw new ChatgptAuthError(NO_SESSION)
    if (isFresh(auth)) return auth.accessToken! // another session refreshed it meanwhile
    try {
      const tokens = await postToken({
        grant_type: 'refresh_token',
        client_id: auth.clientId,
        refresh_token: auth.refreshToken,
      })
      saveChatgptAuth({ ...auth, ...tokenFields(tokens, auth) }, env)
      return tokens.access_token
    } catch (err) {
      if (!(err instanceof TokenError) || !DEAD_SESSION.has(err.code)) throw err
      const { hostId, clientId, subject, email, idToken } = auth
      saveChatgptAuth({ hostId, clientId, subject, email, idToken }, env)
      throw new ChatgptAuthError(`La sesión de ChatGPT ha caducado (${err.code}). Vuelve a entrar con /account add chatgpt.`)
    }
  } finally {
    await release()
  }
}

/** Revokes the session and forgets it, keeping only the machine id. False if OpenAI did not confirm. */
export async function signOutChatgpt(env: Env = process.env): Promise<boolean> {
  const auth = loadChatgptAuth(env)
  if (!auth) return true
  const revoked =
    !auth.refreshToken ||
    (await postForm(REVOKE_URL, {
      token: auth.refreshToken,
      token_type_hint: 'refresh_token',
      client_id: auth.clientId ?? '',
    }).then(
      res => res.ok,
      () => false,
    ))
  saveChatgptAuth({ hostId: auth.hostId }, env)
  return revoked
}

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createSign, generateKeyPairSync } from 'crypto'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  authorizeUrl,
  chatgptAccessToken,
  chatgptAuthPath,
  hasChatgptSession,
  loadChatgptAuth,
  readCallback,
  signInWithChatgpt,
  signOutChatgpt,
  verifyIdToken,
} from './chatgptAuth.js'

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const keys = [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }]

function idToken(claims: object): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const all = { iss: 'https://auth.openai.com', sub: 'user-1', email: 'a@b.c', exp: Date.now() / 1000 + 600, ...claims }
  const body = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(all)}`
  return `${body}.${createSign('RSA-SHA256').update(body).sign(privateKey, 'base64url')}`
}

const PLAN = 'chatgpt.tokens.use.direct'
const session = {
  hostId: 'urn:uuid:h',
  clientId: 'oaiapp_1',
  subject: 'user-1',
  email: 'a@b.c',
  idToken: 'old-id',
  accessToken: 'old',
  refreshToken: 'rt1',
  scopes: [PLAN],
  expiresAt: 0,
}

const realFetch = globalThis.fetch
let env: Record<string, string>
let onToken: (body: URLSearchParams) => Response
let revoked: string[]

beforeEach(() => {
  env = { CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'chatgpt-auth-')) }
  revoked = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input)
    if (url.endsWith('/oauth/token')) return onToken(init.body)
    if (url.endsWith('/oauth/revoke')) return revoked.push(init.body.get('token')) && new Response('')
    if (url.endsWith('/jwks.json')) return Response.json({ keys })
    throw new Error(`petición inesperada: ${url}`)
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  rmSync(env.CLAUDE_CONFIG_DIR!, { recursive: true, force: true })
})

describe('pure steps', () => {
  const attempt = { redirectUri: 'http://127.0.0.1:1455/auth/callback', state: 's', nonce: 'n', verifier: 'v' }

  test('the first sign-in registers the app; later ones reuse the issued client', () => {
    const first = new URL(authorizeUrl({ hostId: 'urn:uuid:h' }, attempt)).searchParams
    expect(first.get('client_id')).toBe('dynamic_agent_client')
    expect(first.get('agent_name_hint')).toBe('EmberHarness')
    expect(first.get('ext_agent_host_id')).toBe('urn:uuid:h')
    expect(first.get('scope')).toBe(`openid profile email offline_access resource.invoke ${PLAN}`)
    expect(first.has('id_token_hint')).toBe(false)

    const later = new URL(authorizeUrl(session, attempt)).searchParams
    expect(later.get('client_id')).toBe('oaiapp_1')
    expect(later.has('agent_name_hint')).toBe(false)
    expect(later.get('id_token_hint')).toBe('old-id')
    expect(later.get('login_hint')).toBe('a@b.c')
  })

  test('readCallback rejects a refusal, another client and an incomplete registration', () => {
    const q = (s: string) => new URLSearchParams(s)
    expect(readCallback(q('code=c&client_id=oaiapp_1'))).toEqual({ code: 'c', clientId: 'oaiapp_1' })
    expect(readCallback(q('code=c'), 'oaiapp_1')).toEqual({ code: 'c', clientId: 'oaiapp_1' })
    expect(() => readCallback(q('error=access_denied'))).toThrow('Permiso rechazado')
    expect(() => readCallback(q('code=c&client_id=oaiapp_2'), 'oaiapp_1')).toThrow('registro distinto')
    expect(() => readCallback(q('code=c'))).toThrow('Registro incompleto')
  })

  test('verifyIdToken accepts only a signed token made for this attempt', () => {
    const want = { clientId: 'oaiapp_1', nonce: 'n' }
    const good = idToken({ aud: 'oaiapp_1', nonce: 'n' })
    expect(verifyIdToken(good, want, keys)).toEqual({ subject: 'user-1', email: 'a@b.c' })
    const [h, , s] = good.split('.')
    const forged = `${h}.${Buffer.from(JSON.stringify({ iss: 'https://auth.openai.com', sub: 'x', aud: 'oaiapp_1', nonce: 'n', exp: 9e9 })).toString('base64url')}.${s}`
    for (const bad of [forged, idToken({ aud: 'other', nonce: 'n' }), idToken({ aud: 'oaiapp_1', nonce: 'x' }), idToken({ aud: 'oaiapp_1', nonce: 'n', exp: 1 }), '']) {
      expect(() => verifyIdToken(bad, want, keys)).toThrow('No se pudo verificar')
    }
  })
})

/** Plays the browser: goes straight to the callback with the given extra parameters. */
function browser(extra: string, seen: { nonce?: string } = {}) {
  return (url: string) => {
    const q = new URL(url).searchParams
    seen.nonce = q.get('nonce')!
    void realFetch(`${q.get('redirect_uri')}?state=forged&code=evil&client_id=evil`)
      .then(r => expect(r.status).toBe(404))
      .then(() => realFetch(`${q.get('redirect_uri')}?state=${q.get('state')}&${extra}`))
  }
}

describe('session', () => {
  test('signs in, ignores a callback with another state and stores the session as 0600', async () => {
    const seen: { nonce?: string } = {}
    onToken = body => {
      expect(Object.fromEntries(body)).toMatchObject({
        grant_type: 'authorization_code', client_id: 'oaiapp_1', code: 'c1', resource: 'https://api.openai.com/v1',
      })
      return Response.json({
        access_token: 'at1', refresh_token: 'rt1', expires_in: 3600, scope: `openid ${PLAN}`,
        id_token: idToken({ aud: 'oaiapp_1', nonce: seen.nonce }),
      })
    }
    expect(hasChatgptSession(env)).toBe(false)
    await signInWithChatgpt({ env, onUrl: browser('code=c1&client_id=oaiapp_1', seen) })
    expect(hasChatgptSession(env)).toBe(true)
    expect(loadChatgptAuth(env)).toMatchObject({ clientId: 'oaiapp_1', subject: 'user-1', email: 'a@b.c', refreshToken: 'rt1' })
    expect(statSync(chatgptAuthPath(env)).mode & 0o777).toBe(0o600)
    expect(await chatgptAccessToken(env)).toBe('at1')
  })

  test('a refused permission leaves no session', async () => {
    await expect(signInWithChatgpt({ env, onUrl: browser('error=access_denied') })).rejects.toThrow('Permiso rechazado')
    expect(hasChatgptSession(env)).toBe(false)
  })

  test('refreshes once for concurrent requests and keeps the rotated token', async () => {
    writeFileSync(chatgptAuthPath(env), JSON.stringify(session))
    let calls = 0
    onToken = body => {
      calls++
      expect(Object.fromEntries(body)).toMatchObject({ grant_type: 'refresh_token', client_id: 'oaiapp_1', refresh_token: 'rt1' })
      return Response.json({ access_token: 'new', refresh_token: 'rt2', expires_in: 3600 })
    }
    expect(await Promise.all([chatgptAccessToken(env), chatgptAccessToken(env)])).toEqual(['new', 'new'])
    expect(calls).toBe(1)
    expect(loadChatgptAuth(env)).toMatchObject({ refreshToken: 'rt2', idToken: 'old-id', scopes: [PLAN] })
  })

  test('a dead session is forgotten but its registration stays; a network failure forgets nothing', async () => {
    writeFileSync(chatgptAuthPath(env), JSON.stringify(session))
    onToken = () => new Response('oops', { status: 503 })
    await expect(chatgptAccessToken(env)).rejects.toThrow('HTTP 503')
    expect(hasChatgptSession(env)).toBe(true)

    onToken = () => Response.json({ error: 'invalid_grant' }, { status: 400 })
    await expect(chatgptAccessToken(env)).rejects.toThrow('ha caducado')
    expect(hasChatgptSession(env)).toBe(false)
    expect(loadChatgptAuth(env)).toMatchObject({ clientId: 'oaiapp_1', hostId: 'urn:uuid:h' })
  })

  test('signing out revokes the session and keeps only the machine id', async () => {
    writeFileSync(chatgptAuthPath(env), JSON.stringify(session))
    expect(await signOutChatgpt(env)).toBe(true)
    expect(revoked).toEqual(['rt1'])
    expect(loadChatgptAuth(env)).toEqual({ hostId: 'urn:uuid:h' })
  })
})

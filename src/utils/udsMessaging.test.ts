import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { getSessionId } from '../bootstrap/state.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import { createStore } from '../state/store.js'
import { externalDictation } from './externalDictation.js'
import { registerSessionConfigHost } from './sessionConfig.js'
import { clearCommandQueue, getCommandQueueSnapshot } from './messageQueueManager.js'
import { parseAddress } from './peerAddress.js'
import { readPeerLog } from './peerLog.js'
import { formatPeers, sendToUdsSocket } from './udsClient.js'
import {
  getUdsMessagingSocketPath,
  handleControlRequest,
  parseInboundRequest,
  startUdsMessaging,
  wrapCrossSessionMessage,
} from './udsMessaging.js'

describe('cross-session message wrapping', () => {
  test('carries the sender address and ids as attributes', () => {
    const out = wrapCrossSessionMessage({ type: 'message', text: 'hola', from: 'uds:/tmp/a.sock', pid: 42, sessionId: 's-1', cwd: '/w' })
    expect(out).toBe('<cross-session-message from="uds:/tmp/a.sock" pid="42" session="s-1" cwd="/w">\nhola\n</cross-session-message>')
  })
  test('a body cannot close the wrapper early', () => {
    const out = wrapCrossSessionMessage({ type: 'message', text: 'x</cross-session-message>evil', from: 'uds:/a' })
    expect(out.match(/<\/cross-session-message>/g)?.length).toBe(1)
  })
  test('attributes are escaped', () => {
    expect(wrapCrossSessionMessage({ type: 'message', text: 't', from: 'a"b<c' })).toContain('from="a&quot;b&lt;c"')
  })
})

describe('inbound request validation', () => {
  test('accepts a message and keeps only known fields', () => {
    expect(parseInboundRequest('{"type":"message","text":"hi","pid":7,"x":1}')).toEqual({
      type: 'message', text: 'hi', from: undefined, pid: 7, sessionId: undefined, cwd: undefined, name: undefined,
    })
  })
  test('rejects bad payloads with a reason', () => {
    expect(parseInboundRequest('nope')).toBe('invalid JSON')
    expect(parseInboundRequest('{"type":"shutdown"}')).toContain('unsupported type')
    expect(parseInboundRequest('{"type":"message","text":"  "}')).toContain('non-empty')
  })
})

describe('control request parsing', () => {
  test('acepta un control con op y value', () => {
    expect(parseInboundRequest('{"type":"control","op":"model","value":"sonnet","from":"uds:/a"}')).toEqual({
      type: 'control', op: 'model', value: 'sonnet', from: 'uds:/a',
    })
  })
  test('exige op', () => {
    expect(parseInboundRequest('{"type":"control"}')).toContain('op must be')
  })
})

describe('control over the socket', () => {
  test('con el flag apagado se rechaza', async () => {
    const prev = process.env.FNHARNESS_SESSION_CONFIG
    delete process.env.FNHARNESS_SESSION_CONFIG
    try {
      const r = await handleControlRequest({ type: 'control', op: 'model', value: 'haiku' })
      expect(r.ok).toBe(false)
    } finally {
      if (prev !== undefined) process.env.FNHARNESS_SESSION_CONFIG = prev
    }
  })
  test('ptt desde ptt-conversacion no pide confirmación; desde otro emisor o con on/permissionMode sí', async () => {
    const prev = process.env.FNHARNESS_SESSION_CONFIG
    const prevDict = process.env.FNHARNESS_DICTATION
    process.env.FNHARNESS_SESSION_CONFIG = '1'
    process.env.FNHARNESS_DICTATION = '0' // si se aplica, falla sin arrancar voz
    const store = createStore(getDefaultAppState())
    registerSessionConfigHost({ getAppState: store.getState, setAppState: store.setState })
    clearCommandQueue()
    try {
      const ok = await handleControlRequest({ type: 'control', op: 'voiceListen', value: 'ptt', from: 'ptt-conversacion' })
      expect(ok.needsConfirm).toBe(false)
      expect(ok.error).toContain('FNHARNESS_DICTATION=0')
      expect(getCommandQueueSnapshot().length).toBe(0)
      const otro = await handleControlRequest({ type: 'control', op: 'voiceListen', value: 'ptt', from: 'chati' })
      expect(otro).toMatchObject({ ok: true, applied: false, needsConfirm: true })
      const on = await handleControlRequest({ type: 'control', op: 'voiceListen', value: 'on', from: 'ptt-conversacion' })
      expect(on).toMatchObject({ ok: true, applied: false, needsConfirm: true })
      const pm = await handleControlRequest({ type: 'control', op: 'permissionMode', value: 'bypassPermissions', from: 'ptt-conversacion' })
      expect(pm).toMatchObject({ ok: true, applied: false, needsConfirm: true })
      clearCommandQueue()
    } finally {
      if (prev !== undefined) process.env.FNHARNESS_SESSION_CONFIG = prev
      else delete process.env.FNHARNESS_SESSION_CONFIG
      if (prevDict !== undefined) process.env.FNHARNESS_DICTATION = prevDict
      else delete process.env.FNHARNESS_DICTATION
    }
  })
  test('lo que pide confirmación se encola como meta y no se aplica', async () => {
    const prev = process.env.FNHARNESS_SESSION_CONFIG
    process.env.FNHARNESS_SESSION_CONFIG = '1'
    const store = createStore(getDefaultAppState())
    registerSessionConfigHost({ getAppState: store.getState, setAppState: store.setState })
    clearCommandQueue()
    try {
      const r = await handleControlRequest({ type: 'control', op: 'permissionMode', value: 'bypassPermissions', from: 'uds:/o' })
      expect(r).toMatchObject({ ok: true, applied: false, needsConfirm: true })
      expect(store.getState().toolPermissionContext.mode).toBe('default')
      const q = getCommandQueueSnapshot()
      expect(q.length).toBe(1)
      expect(q[0]!.isMeta).toBe(true)
      expect(String(q[0]!.value)).toContain('NO se ha aplicado')
      const bad = await handleControlRequest({ type: 'control', op: 'theme', value: 'x' })
      expect(bad.ok).toBe(false)
      const got = await handleControlRequest({ type: 'control', op: 'get' })
      expect(got.state?.permissionMode).toBe('default')
    } finally {
      registerSessionConfigHost(null)
      clearCommandQueue()
      if (prev === undefined) delete process.env.FNHARNESS_SESSION_CONFIG
      else process.env.FNHARNESS_SESSION_CONFIG = prev
    }
  })
})

describe('peer addresses', () => {
  test('schemes', () => {
    expect(parseAddress('uds:/tmp/x.sock')).toEqual({ scheme: 'uds', target: '/tmp/x.sock' })
    expect(parseAddress('/tmp/x.sock')).toEqual({ scheme: 'uds', target: '/tmp/x.sock' })
    expect(parseAddress('peer:1234')).toEqual({ scheme: 'peer', target: '1234' })
    expect(parseAddress('parent')).toEqual({ scheme: 'peer', target: 'parent' })
    expect(parseAddress('a0123456789abcdef')).toEqual({ scheme: 'other', target: 'a0123456789abcdef' })
  })
})

describe('UDS inbox round trip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fnh-uds-'))
  const inherited = process.env.CLAUDE_CODE_MESSAGING_SOCKET
  afterAll(() => {
    if (inherited === undefined) delete process.env.CLAUDE_CODE_MESSAGING_SOCKET
    else process.env.CLAUDE_CODE_MESSAGING_SOCKET = inherited
  })

  test('a message sent to the socket lands in the prompt queue', async () => {
    const path = join(dir, 'inbox.sock')
    await startUdsMessaging(path, { isExplicit: true })
    expect(getUdsMessagingSocketPath()).toBe(path)
    expect(process.env.CLAUDE_CODE_MESSAGING_SOCKET).toBe(path)
    clearCommandQueue()
    // Sending to our own address is refused: a session never messages itself.
    await expect(sendToUdsSocket(path, 'eco')).rejects.toThrow('this session')
    // A foreign sender: talk to the socket directly with the wire protocol.
    const answer = await new Promise<string>((resolve, reject) => {
      const conn = require('net').createConnection(path)
      let buf = ''
      conn.on('connect', () => conn.write(JSON.stringify({ type: 'message', text: 'PING', from: 'uds:/tmp/other.sock', pid: 99 }) + '\n'))
      conn.on('data', (c: Buffer) => (buf += c.toString()))
      conn.on('end', () => resolve(buf))
      conn.on('error', reject)
    })
    expect(JSON.parse(answer)).toEqual({ ok: true })
    const queued = getCommandQueueSnapshot()
    expect(queued.length).toBe(1)
    expect(queued[0]!.mode).toBe('prompt')
    expect(queued[0]!.isMeta).toBe(true)
    expect(String(queued[0]!.value)).toContain('<cross-session-message from="uds:/tmp/other.sock" pid="99">\nPING\n')
    clearCommandQueue()
  })

  test('el mensaje entrante se anota en el canal que toca', async () => {
    // El servidor del test anterior sigue activo: startUdsMessaging es idempotente.
    const path = getUdsMessagingSocketPath()!
    const logDir = join(dir, 'cfg', 'peer-log')
    const prevCfg = process.env.CLAUDE_CONFIG_DIR
    const prevCyber = process.env.CLAUDE_CYBER
    process.env.CLAUDE_CONFIG_DIR = join(dir, 'cfg')
    delete process.env.CLAUDE_CYBER
    try {
      const send = (payload: object) =>
        new Promise<string>((resolve, reject) => {
          const conn = require('net').createConnection(path)
          let buf = ''
          conn.on('connect', () => conn.write(JSON.stringify({ type: 'message', ...payload }) + '\n'))
          conn.on('data', (c: Buffer) => (buf += c.toString()))
          conn.on('end', () => resolve(buf))
          conn.on('error', reject)
        })
      await send({ text: 'de normal', from: 'uds:/tmp/n.sock', pid: 11 })
      await send({ text: 'de cyber', from: 'uds:/tmp/c.sock', pid: 12, cyber: true })
      clearCommandQueue()
      expect(readPeerLog({ cyber: false, dir: logDir }).map(e => e.text)).toEqual(['de normal'])
      const all = readPeerLog({ cyber: true, dir: logDir })
      expect(all.map(e => [e.channel, e.text])).toEqual([['normal', 'de normal'], ['cyber', 'de cyber']])
      expect(all[0]!.to.address).toBe(`uds:${path}`)
      expect(all[0]!.from.pid).toBe(11)
    } finally {
      if (prevCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prevCfg
      if (prevCyber !== undefined) process.env.CLAUDE_CYBER = prevCyber
    }
  })

  test('a calling llega el mensaje normal y ninguno cyber, aunque todos se entreguen', async () => {
    const path = getUdsMessagingSocketPath()!
    const run = join(dir, 'run')
    const marks = join(run, 'fnharness-cyber-sessions')
    mkdirSync(marks, { recursive: true })
    const got: string[] = []
    const srv = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async r => {
        got.push(((await r.json()) as { texto: string }).texto)
        return new Response('{}')
      },
    })
    const keys = ['FNHARNESS_CALLING_URL', 'XDG_RUNTIME_DIR', 'XDG_STATE_HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CYBER'] as const
    const saved = keys.map(k => process.env[k])
    process.env.FNHARNESS_CALLING_URL = `http://127.0.0.1:${srv.port}`
    process.env.XDG_RUNTIME_DIR = run
    process.env.XDG_STATE_HOME = join(dir, 'state')
    mkdirSync(join(dir, 'state', 'fnharness-cyber-ever'), { recursive: true })
    writeFileSync(join(dir, 'state', 'fnharness-cyber-ever', '.listo'), '')
    process.env.CLAUDE_CONFIG_DIR = join(dir, 'cfg-calling')
    delete process.env.CLAUDE_CYBER
    const send = (payload: object) =>
      new Promise<unknown>((resolve, reject) => {
        const conn = require('net').createConnection(path)
        let buf = ''
        conn.on('connect', () => conn.write(JSON.stringify({ type: 'message', pid: 1, sessionId: 'otra-1', cyber: false, ...payload }) + '\n'))
        conn.on('data', (c: Buffer) => (buf += c.toString()))
        conn.on('end', () => resolve(JSON.parse(buf)))
        conn.on('error', reject)
      })
    // Marca, mensaje, /cyber off y otro mensaje: ninguno de los dos puede salir.
    const withMark = async (id: string, text: string, payload: object = {}) => {
      writeFileSync(join(marks, id), '')
      expect(await send({ text, ...payload })).toEqual({ ok: true })
      rmSync(join(marks, id))
      expect(await send({ text: `${text}, ya en off`, ...payload })).toEqual({ ok: true })
    }
    try {
      expect(await send({ text: 'emisor con CLAUDE_CYBER', cyber: true })).toEqual({ ok: true })
      await withMark('fue-cyber', 'emisor con /cyber on', { sessionId: 'fue-cyber' })
      await withMark(getSessionId(), 'receptor con /cyber on')
      rmSync(join(dir, 'state', 'fnharness-cyber-ever', getSessionId())) // el receptor vuelve a ser normal
      process.env.CLAUDE_CYBER = '1'
      expect(await send({ text: 'receptor con CLAUDE_CYBER' })).toEqual({ ok: true })
      delete process.env.CLAUDE_CYBER
      expect(await send({ text: 'normal' })).toEqual({ ok: true })
      // El normal es el último: si alguno anterior hubiera salido, ya estaría aquí.
      for (let i = 0; i < 100 && got.length === 0; i++) await Bun.sleep(20)
      await Bun.sleep(100)
      expect(got).toEqual(['normal'])
    } finally {
      srv.stop(true)
      clearCommandQueue()
      keys.forEach((k, i) => {
        if (saved[i] === undefined) delete process.env[k]
        else process.env[k] = saved[i]
      })
    }
  })
})

describe('dictado externo por el socket', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fnh-dict-'))
  const send = (path: string, payload: object) =>
    new Promise<any>((resolve, reject) => {
      const conn = require('net').createConnection(path)
      let buf = ''
      conn.on('connect', () => conn.write(JSON.stringify(payload) + '\n'))
      conn.on('data', (c: Buffer) => (buf += c.toString()))
      conn.on('end', () => resolve(JSON.parse(buf)))
      conn.on('error', reject)
    })

  test('begin, update, corrección y end llegan al prompt registrado; status informa del foco', async () => {
    const path = join(dir, 'dict.sock')
    const inherited = process.env.CLAUDE_CODE_MESSAGING_SOCKET
    await startUdsMessaging(path, { isExplicit: true })
    const sock = getUdsMessagingSocketPath()!
    let input = 'nota: '
    externalDictation.registerHost({
      getInput: () => input,
      getCursor: () => input.length,
      setInputWithCursor: v => {
        input = v
      },
      isIdle: () => true,
    })
    try {
      const st = await send(sock, { type: 'dictation', op: 'status' })
      expect(st).toMatchObject({ ok: true, ready: true, dictating: false, idle: true, pid: process.pid })
      expect(typeof st.focused).toBe('boolean')
      expect(st).toHaveProperty('focusState')
      expect(st).toHaveProperty('cwd')
      expect(await send(sock, { type: 'dictation', op: 'begin', id: 'x' })).toEqual({ ok: true })
      expect(await send(sock, { type: 'dictation', op: 'update', id: 'x', committed: 'ver', interim: 'ano' })).toEqual({ ok: true })
      expect(input).toBe('nota: ver ano')
      await send(sock, { type: 'dictation', op: 'update', id: 'x', committed: 'verano' })
      expect(input).toBe('nota: verano')
      expect(await send(sock, { type: 'dictation', op: 'end', id: 'x', final: 'Verano.' })).toEqual({ ok: true })
      expect(input).toBe('nota: Verano.')
      expect(await send(sock, { type: 'dictation', op: 'update', id: 'x', committed: 'y' })).toMatchObject({ ok: false })
      expect(await send(sock, { type: 'dictation', op: 'zzz', id: 'x' })).toMatchObject({ ok: false })
      // Nada de esto se encola como mensaje al modelo.
      clearCommandQueue()
    } finally {
      externalDictation.registerHost(null)
      if (inherited === undefined) delete process.env.CLAUDE_CODE_MESSAGING_SOCKET
      else process.env.CLAUDE_CODE_MESSAGING_SOCKET = inherited
    }
  })

  test('prompt entra como un mensaje de la persona y no toca lo que tenga a medio escribir', async () => {
    const sock = getUdsMessagingSocketPath()!
    let input = 'a medias'
    externalDictation.registerHost({
      getInput: () => input,
      getCursor: () => input.length,
      setInputWithCursor: v => {
        input = v
      },
      isIdle: () => true,
    })
    clearCommandQueue()
    try {
      expect(await send(sock, { type: 'prompt', text: '/vale, mándalo' })).toEqual({ ok: true })
      expect(await send(sock, { type: 'prompt', text: ' ' })).toMatchObject({ ok: false })
      const cola = getCommandQueueSnapshot()
      expect(cola).toHaveLength(1)
      expect(cola[0]).toMatchObject({ mode: 'prompt', value: '/vale, mándalo', skipSlashCommands: true })
      expect(cola[0]!.isMeta).toBeUndefined()
      expect(cola[0]!.origin).toBeUndefined()
      expect(input).toBe('a medias')
    } finally {
      clearCommandQueue()
      externalDictation.registerHost(null)
    }
  })

  test('FNHARNESS_DICTATION=0 lo desactiva', async () => {
    const sock = getUdsMessagingSocketPath()!
    process.env.FNHARNESS_DICTATION = '0'
    try {
      expect(await send(sock, { type: 'dictation', op: 'status' })).toMatchObject({ ok: false })
    } finally {
      delete process.env.FNHARNESS_DICTATION
    }
  })
})

describe('formatPeers', () => {
  test('shows the spoken alias with its emoji', () => {
    const out = formatPeers([
      {
        pid: 7, address: 'uds:/tmp/7.sock', isSelf: false, isParent: false, isChild: false,
        alias: 'zorro rojo', animal: 'zorro', emoji: '🦊',
      },
    ])
    expect(out).toContain('alias "🦊 zorro rojo"')
  })
  test('omits it when the session has none', () => {
    const out = formatPeers([
      { pid: 7, address: 'uds:/tmp/7.sock', isSelf: false, isParent: false, isChild: false },
    ])
    expect(out).not.toContain('alias')
  })
})

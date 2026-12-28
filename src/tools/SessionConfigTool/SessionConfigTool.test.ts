import { describe, expect, test } from 'bun:test'
import { applySessionConfig } from '../../utils/sessionConfig.js'
import { planResume } from './resumeOp.js'
import { SessionConfigTool } from './SessionConfigTool.js'

const perm = (input: { op: string; value?: string | boolean | number }) =>
  SessionConfigTool.checkPermissions(input, {} as never)

describe('SessionConfig checkPermissions', () => {
  test('leer y bajar modelo/effort no piden confirmación', async () => {
    for (const input of [{ op: 'get' }, { op: 'model', value: 'haiku' }, { op: 'effort', value: 'low' }, { op: 'thinking', value: 'off' }, { op: 'permissionMode', value: 'plan' }]) {
      expect((await perm(input)).behavior).toBe('allow')
    }
  })
  test('subir permisos y cambiar de perfil preguntan', async () => {
    for (const input of [{ op: 'permissionMode', value: 'acceptEdits' }, { op: 'permissionMode', value: 'bypassPermissions' }, { op: 'perfil', value: 'minimo' }]) {
      expect((await perm(input)).behavior).toBe('ask')
    }
  })
  test('voiceListen: apagar sin confirmar, encender pregunta', async () => {
    expect((await perm({ op: 'voiceListen', value: 'off' })).behavior).toBe('allow')
    expect((await perm({ op: 'voiceListen', value: 'false' })).behavior).toBe('allow')
    expect((await perm({ op: 'voiceListen', value: 'on' })).behavior).toBe('ask')
    expect((await perm({ op: 'voiceListen', value: '1' })).behavior).toBe('ask')
    // valor inválido: nada que confirmar, se rechaza en call()
    expect((await perm({ op: 'voiceListen', value: 'quizas' })).behavior).toBe('allow')
  })
  test('solo está activa con FNHARNESS_SESSION_CONFIG=1', () => {
    const prev = process.env.FNHARNESS_SESSION_CONFIG
    delete process.env.FNHARNESS_SESSION_CONFIG
    expect(SessionConfigTool.isEnabled()).toBe(false)
    process.env.FNHARNESS_SESSION_CONFIG = '1'
    expect(SessionConfigTool.isEnabled()).toBe(true)
    if (prev === undefined) delete process.env.FNHARNESS_SESSION_CONFIG
    else process.env.FNHARNESS_SESSION_CONFIG = prev
  })
})

describe('SessionConfig resume', () => {
  const A = 'a9bbc836-7c8b-4ebe-b1ff-c6cf82b35c7b'
  const self = { sessionId: '11111111-2222-4333-8444-555555555555', pid: 1 }
  const hit = () => ({ kind: 'ok' as const, sessionId: A, alias: 'elefante verde', candidates: 1 })

  test('encola el /resume de la conversación pedida, por alias o por id', () => {
    expect(planResume('elefante', hit, [], self)).toEqual({ ok: true, command: '/resume elefante verde', label: 'elefante verde' })
    expect(planResume(A, hit, [], self)).toMatchObject({ ok: true, command: `/resume ${A}` })
  })
  test('rechaza la actual, la abierta en otra terminal, la desconocida y la vacía', () => {
    expect(planResume('elefante verde', hit, [], { sessionId: A, pid: 1 })).toMatchObject({ ok: false })
    expect(planResume('elefante verde', hit, [{ pid: 2, sessionId: A }], self)).toMatchObject({ ok: false, error: expect.stringContaining('pid 2') })
    expect(planResume('gato negro', () => ({ kind: 'none', available: ['🦊 zorro rojo'] }), [], self)).toMatchObject({ ok: false, error: expect.stringContaining('zorro rojo') })
    expect(planResume(' ', hit, [], self)).toMatchObject({ ok: false })
  })
  test('otra sesión no puede pedirlo por el socket', async () => {
    const r = await applySessionConfig({ op: 'resume', value: 'elefante verde', origin: 'socket', confirmed: true }, {} as never)
    expect(r).toMatchObject({ ok: false, applied: false })
  })
})

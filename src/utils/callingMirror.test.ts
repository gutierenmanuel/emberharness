import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { buildCallingMessage, callingUrl, PRIVATE_TEXT } from './callingMirror.js'

const dir = mkdtempSync(join(tmpdir(), 'fnh-calling-'))
const env = { XDG_RUNTIME_DIR: dir } as NodeJS.ProcessEnv
const marks = join(dir, 'fnharness-cyber-sessions')
mkdirSync(marks)
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const self = { pid: 2, sessionId: 'yo-123456789' }
const msg = { text: 'hola', pid: 1, sessionId: 'otra-123456789', cyber: false }

describe('qué se publica en calling', () => {
  test('un mensaje normal, con los dos nombres', () => {
    expect(buildCallingMessage({ ...msg, name: 'pulpo' }, { ...self, name: 'pato' }, env)).toEqual({
      de: 'pulpo', de_session: 'otra-123456789', de_pid: 1, para: 'pato', texto: 'hola', entregar: false,
    })
    expect(buildCallingMessage(msg, self, env)!.de).toBe('sesion otra-123')
  })

  test('nada cyber: ni por la marca del mensaje, ni por el entorno, ni por /cyber on en cualquiera de los dos', () => {
    expect(buildCallingMessage({ ...msg, cyber: true }, self, env)).toBeNull()
    expect(buildCallingMessage(msg, self, { ...env, CLAUDE_CYBER: '1' })).toBeNull()
    for (const id of [msg.sessionId, self.sessionId]) {
      const mark = join(marks, id)
      writeFileSync(mark, '')
      expect(buildCallingMessage(msg, self, env)).toBeNull()
      rmSync(mark)
    }
    expect(buildCallingMessage(msg, self, env)).not.toBeNull()
  })

  test('si no se puede saber si es cyber, no se publica', () => {
    expect(buildCallingMessage({ ...msg, cyber: undefined }, self, env)).toBeNull()
    expect(buildCallingMessage({ ...msg, sessionId: undefined }, self, env)).toBeNull()
    expect(buildCallingMessage({ ...msg, sessionId: '../x' }, self, env)).toBeNull()
  })

  test('lo que parece un secreto sale sin contenido', () => {
    for (const text of ['usa ghp_' + 'a1B2'.repeat(9), 'la contraseña: hola-que-tal', 'token=abcdef123456', 'Authorization: Bearer abcdefghij0123456789']) {
      expect(buildCallingMessage({ ...msg, text }, self, env)!.texto).toBe(PRIVATE_TEXT)
    }
    expect(buildCallingMessage({ ...msg, text: 'la clave es partir la tarea' }, self, env)!.texto).toBe('la clave es partir la tarea')
  })

  test('solo a loopback, y se puede apagar', () => {
    expect(callingUrl({})).toBe('http://127.0.0.1:4390')
    expect(callingUrl({ NODE_ENV: 'test' })).toBeNull()
    expect(callingUrl({ FNHARNESS_CALLING_URL: '0' })).toBeNull()
    expect(callingUrl({ FNHARNESS_CALLING_URL: 'http://example.com' })).toBeNull()
  })
})

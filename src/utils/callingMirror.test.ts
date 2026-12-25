import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { inheritCyber, rememberCyber } from './cyberHistory.js'
import { buildCallingMessage, callingUrl, PRIVATE_TEXT } from './callingMirror.js'

const dir = mkdtempSync(join(tmpdir(), 'fnh-calling-'))
const env = { XDG_RUNTIME_DIR: dir, XDG_STATE_HOME: join(dir, 'state') } as NodeJS.ProcessEnv
const marks = join(dir, 'fnharness-cyber-sessions')
mkdirSync(marks)
const ever = join(dir, 'state', 'fnharness-cyber-ever')
mkdirSync(ever, { recursive: true })
writeFileSync(join(ever, '.listo'), '')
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
    for (const [de, para] of [['cy-emisor', self.sessionId], [msg.sessionId, 'cy-receptor']] as const) {
      const mark = join(marks, de.startsWith('cy') ? de : para)
      const build = () => buildCallingMessage({ ...msg, sessionId: de }, { ...self, sessionId: para }, env)
      expect(build()).not.toBeNull()
      writeFileSync(mark, '')
      expect(build()).toBeNull()
      rmSync(mark) // /cyber off: lo hablado sigue ahí, no vuelve a publicar
      expect(build()).toBeNull()
    }
    expect(buildCallingMessage(msg, self, env)).not.toBeNull()
  })

  test('una copia de una sesión que fue cyber tampoco publica', () => {
    rememberCyber('origen-cy', env)
    inheritCyber('origen-cy', 'copia-cy', env)
    inheritCyber(msg.sessionId, 'copia-normal', env)
    expect(buildCallingMessage({ ...msg, sessionId: 'copia-cy' }, self, env)).toBeNull()
    expect(buildCallingMessage({ ...msg, sessionId: 'copia-normal' }, self, env)).not.toBeNull()
  })

  test('un registro roto, ilegible o sin estrenar no se da por limpio', () => {
    const con = (state: string) => buildCallingMessage(msg, self, { ...env, XDG_STATE_HOME: join(dir, state) })
    expect(con('state')).not.toBeNull()
    expect(con('nunca-creado')).toBeNull()
    mkdirSync(join(dir, 'sin-listo', 'fnharness-cyber-ever'), { recursive: true })
    expect(con('sin-listo')).toBeNull()
    mkdirSync(join(dir, 'fichero'))
    writeFileSync(join(dir, 'fichero', 'fnharness-cyber-ever'), 'basura')
    expect(con('fichero')).toBeNull()
    writeFileSync(join(ever, 'con-basura'), 'basura')
    expect(buildCallingMessage({ ...msg, sessionId: 'con-basura' }, self, env)).toBeNull()
    if (process.getuid?.() !== 0) {
      chmodSync(ever, 0o000)
      expect(con('state')).toBeNull()
      chmodSync(ever, 0o700)
    }
  })

  test('si no se puede saber si es cyber, no se publica', () => {
    expect(buildCallingMessage({ ...msg, cyber: undefined }, self, env)).toBeNull()
    expect(buildCallingMessage({ ...msg, sessionId: undefined }, self, env)).toBeNull()
    expect(buildCallingMessage({ ...msg, sessionId: '../x' }, self, env)).toBeNull()
  })

  test('lo que parece un secreto sale sin contenido', () => {
    expect(buildCallingMessage({ ...msg, text: 'mira:\nDB_PASSWORD=inventada1\nluego hablamos' }, self, env)!.texto).toBe(PRIVATE_TEXT)
    expect(buildCallingMessage({ ...msg, text: 'mira la rama' }, self, env)!.texto).toBe('mira la rama')
  })

  test('solo a loopback, y se puede apagar', () => {
    expect(callingUrl({})).toBe('http://127.0.0.1:4390')
    expect(callingUrl({ NODE_ENV: 'test' })).toBeNull()
    expect(callingUrl({ FNHARNESS_CALLING_URL: '0' })).toBeNull()
    expect(callingUrl({ FNHARNESS_CALLING_URL: 'http://example.com' })).toBeNull()
  })
})

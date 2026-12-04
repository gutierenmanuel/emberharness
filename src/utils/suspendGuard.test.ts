import { describe, expect, test } from 'bun:test'
import { EventEmitter } from 'events'
import { installSuspendGuard } from './suspendGuard.js'

describe('installSuspendGuard', () => {
  test('registra un SIGTSTP que no hace nada (sustituye a la acción de parar)', () => {
    const fake = new EventEmitter() as unknown as NodeJS.Process
    expect(installSuspendGuard(fake, 'linux')).toBe(true)
    expect(fake.listenerCount('SIGTSTP')).toBe(1)
    expect(() => fake.emit('SIGTSTP', 'SIGTSTP')).not.toThrow()
  })
  test('en Windows no instala nada', () => {
    const fake = new EventEmitter() as unknown as NodeJS.Process
    expect(installSuspendGuard(fake, 'win32')).toBe(false)
    expect(fake.listenerCount('SIGTSTP')).toBe(0)
  })
})

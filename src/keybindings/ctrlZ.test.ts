import { describe, expect, test } from 'bun:test'
import { InputEvent } from '../ink/events/input-event.js'
import { INITIAL_STATE, parseMultipleKeypresses, type ParsedKey } from '../ink/parse-keypress.js'
import { DEFAULT_BINDINGS } from './defaultBindings.js'
import { TERMINAL_RESERVED } from './reservedShortcuts.js'
import { matchesKeystroke } from './match.js'
import { parseKeystroke } from './parser.js'

function eventFor(seq: string): InputEvent {
  const [keys] = parseMultipleKeypresses(INITIAL_STATE, seq)
  return new InputEvent(keys.find(x => x.kind === 'key') as ParsedKey)
}
const matches = (seq: string, binding: string) => {
  const ev = eventFor(seq)
  return matchesKeystroke(ev.input, ev.key, parseKeystroke(binding))
}

const chat = () => {
  const block = DEFAULT_BINDINGS.find(b => b.context === 'Chat')!
  return block.bindings as Record<string, string>
}

describe('Ctrl+Z', () => {
  test('el byte \\x1a es ctrl+z, también en CSI u de kitty', () => {
    expect(matches('\x1a', 'ctrl+z')).toBe(true)
    expect(matches('\x1b[122;5u', 'ctrl+z')).toBe(true)
  })
  test('ctrl+z deshace en el prompt y no es un atajo reservado de la terminal', () => {
    expect(chat()['ctrl+z']).toBe('chat:undo')
    expect(TERMINAL_RESERVED.map(r => r.key)).not.toContain('ctrl+z')
  })
  test('rehacer y suspender son acciones explícitas distintas de ctrl+z', () => {
    expect(chat()['ctrl+shift+z']).toBe('chat:redo')
    expect(chat()['ctrl+x ctrl+y']).toBe('chat:redo')
    expect(chat()['ctrl+x ctrl+z']).toBe('chat:suspend')
    expect(matches('\x1b[122;6u', 'ctrl+shift+z')).toBe(true)
    expect(matches('\x1b[122;6u', 'ctrl+z')).toBe(false)
  })
  test('nada más en ningún contexto responde a ctrl+z con suspender', () => {
    for (const block of DEFAULT_BINDINGS) {
      for (const [k, action] of Object.entries(block.bindings as Record<string, string>)) {
        if (/(^| )ctrl\+z$/.test(k) && k === 'ctrl+z') expect(action).toBe('chat:undo')
        if (/suspend/i.test(String(action))) expect(k).toBe('ctrl+x ctrl+z')
      }
    }
  })
})

import { describe, expect, test } from 'bun:test'
import cases from './secretMention.cases.json'
import { mentionsSecret } from './secretMention.js'

describe('mensajes con credenciales', () => {
  test.each(cases.tapar)('tapa: %s', text => {
    expect(mentionsSecret(text)).toBe(true)
    expect(mentionsSecret(`Hola, para el despliegue:\n${text}\ny me dices.`)).toBe(true)
  })
  test.each(cases.dejar)('deja: %s', text => {
    expect(mentionsSecret(text)).toBe(false)
  })
})

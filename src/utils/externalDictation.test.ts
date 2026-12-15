import { afterEach, describe, expect, test } from 'bun:test'
import {
  composeDictationBlock,
  DictationController,
  type DictationIO,
  parseDictationRequest,
} from './externalDictation.js'

/** Prompt falso: guarda el texto y el cursor como lo haría el REPL. */
function fakePrompt(initial = '', cursor = initial.length) {
  const p = {
    input: initial,
    cursor,
    idle: true,
    /** Lo que el prompt envió como si fuera Enter. */
    sent: [] as string[],
    io: null as unknown as DictationIO,
    /** La persona teclea o borra: cambia el texto sin pasar por el dictado. */
    type(value: string, at = value.length) {
      p.input = value
      p.cursor = at
    },
  }
  p.io = {
    getInput: () => p.input,
    getCursor: () => p.cursor,
    setInputWithCursor: (v, c) => {
      p.input = v
      p.cursor = c
    },
    isIdle: () => p.idle,
    submit: t => {
      p.sent.push(t)
      p.input = ''
      p.cursor = 0
    },
  }
  return p
}

function setup(initial = '', cursor?: number) {
  const prompt = fakePrompt(initial, cursor)
  const ctl = new DictationController({ ttlMs: 60_000 })
  ctl.registerHost(prompt.io)
  return { prompt, ctl }
}

const req = (op: string, rest: Record<string, unknown> = {}) => {
  const r = parseDictationRequest({ op, id: 'd1', ...rest })
  if (typeof r === 'string') throw new Error(r)
  return r
}

describe('parseDictationRequest', () => {
  test('acepta begin, update, end, cancel y status', () => {
    expect(parseDictationRequest({ op: 'begin', id: 'a' })).toEqual({ type: 'dictation', op: 'begin', id: 'a' })
    expect(parseDictationRequest({ op: 'update', id: 'a', committed: 'hola', interim: 'mu' })).toEqual({
      type: 'dictation', op: 'update', id: 'a', committed: 'hola', interim: 'mu',
    })
    expect(parseDictationRequest({ op: 'end', id: 'a', final: 'hola mundo' })).toEqual({
      type: 'dictation', op: 'end', id: 'a', final: 'hola mundo',
    })
    expect(parseDictationRequest({ op: 'cancel', id: 'a' })).toEqual({ type: 'dictation', op: 'cancel', id: 'a' })
    expect(parseDictationRequest({ op: 'status' })).toEqual({ type: 'dictation', op: 'status' })
  })
  test('rechaza op desconocida, id vacío y campos que no son texto', () => {
    expect(parseDictationRequest({ op: 'x', id: 'a' })).toContain('unsupported dictation op')
    expect(parseDictationRequest({ op: 'begin' })).toContain('id must be')
    expect(parseDictationRequest({ op: 'begin', id: '' })).toContain('id must be')
    expect(parseDictationRequest({ op: 'update', id: 'a', committed: 3 })).toContain('committed must be a string')
  })
  test('null equivale a ausente', () => {
    expect(parseDictationRequest({ op: 'update', id: 'a', committed: 'x', interim: null })).toEqual({
      type: 'dictation', op: 'update', id: 'a', committed: 'x',
    })
  })
})

describe('composeDictationBlock', () => {
  test('prompt vacío: el bloque es todo el texto y solo el interim es tenue', () => {
    expect(composeDictationBlock('', '', 'hola', 'mun')).toEqual({
      value: 'hola mun',
      cursor: 8,
      interimRange: { start: 5, end: 8 },
    })
  })
  test('sin interim no hay tramo tenue', () => {
    expect(composeDictationBlock('', '', 'hola', '').interimRange).toBeNull()
  })
  test('solo interim: el tramo empieza en el texto', () => {
    expect(composeDictationBlock('', '', '', 'ho')).toEqual({ value: 'ho', cursor: 2, interimRange: { start: 0, end: 2 } })
  })
  test('espacio entre prefijo, bloque y sufijo solo cuando hace falta', () => {
    expect(composeDictationBlock('abc', 'xyz', 'hola', '').value).toBe('abc hola xyz')
    expect(composeDictationBlock('abc ', ' xyz', 'hola', '').value).toBe('abc hola xyz')
    expect(composeDictationBlock('abc', 'xyz', 'hola', '').cursor).toBe('abc hola'.length)
  })
  test('no duplica el espacio que ya trae el interim ni el committed', () => {
    expect(composeDictationBlock('', '', 'hola ', 'mundo').value).toBe('hola mundo')
    expect(composeDictationBlock('', '', 'hola', ' mundo').value).toBe('hola mundo')
  })
  test('sin texto no añade espacios', () => {
    expect(composeDictationBlock('abc', 'xyz', '', '')).toEqual({ value: 'abcxyz', cursor: 3, interimRange: null })
  })
})

describe('DictationController', () => {
  test('begin no toca el prompt', () => {
    const { prompt, ctl } = setup('hola')
    expect(ctl.handle(req('begin'))).toEqual({ ok: true })
    expect(prompt.input).toBe('hola')
    expect(ctl.isActive()).toBe(true)
  })

  test('update inserta en el cursor de begin y marca el interim', () => {
    const { prompt, ctl } = setup('uno  dos', 4)
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'hola', interim: 'mu' }))
    expect(prompt.input).toBe('uno hola mu dos')
    const range = ctl.getInterimRange()
    expect(prompt.input.slice(range!.start, range!.end)).toBe('mu')
    expect(prompt.cursor).toBe(prompt.input.indexOf('mu') + 2)
  })

  test('cada update reemplaza el bloque entero: una corrección sobre lo ya mostrado no deja restos', () => {
    const { prompt, ctl } = setup('antes ', 6)
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'ver', interim: 'ano' }))
    expect(prompt.input).toBe('antes ver ano')
    // Whisper corrige «ver ano» en «verano» y confirma.
    ctl.handle(req('update', { committed: 'verano', interim: '' }))
    expect(prompt.input).toBe('antes verano')
    expect(ctl.getInterimRange()).toBeNull()
    // Y corrige hacia atrás lo ya confirmado.
    ctl.handle(req('update', { committed: 'invierno', interim: 'frío' }))
    expect(prompt.input).toBe('antes invierno frío')
  })

  test('un update sin un campo lo toma como vacío (el bloque se describe entero)', () => {
    const { prompt, ctl } = setup()
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'hola', interim: 'a' }))
    ctl.handle(req('update', { interim: 'mundo' }))
    expect(prompt.input).toBe('mundo')
    ctl.handle(req('update', { committed: 'hola' }))
    expect(prompt.input).toBe('hola')
    expect(ctl.getInterimRange()).toBeNull()
  })

  test('el texto de después del cursor se conserva', () => {
    const { prompt, ctl } = setup('inicio fin', 6)
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'medio' }))
    expect(prompt.input).toBe('inicio medio fin')
    ctl.handle(req('update', { committed: 'medio largo', interim: 'x' }))
    expect(prompt.input).toBe('inicio medio largo x fin')
  })

  test('end deja el final como texto normal, sin tenue, y no envía nada', () => {
    const { prompt, ctl } = setup('a ', 2)
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'hola', interim: 'mun' }))
    expect(ctl.handle(req('end', { final: 'Hola, mundo.' }))).toEqual({ ok: true })
    expect(prompt.input).toBe('a Hola, mundo.')
    expect(prompt.cursor).toBe(prompt.input.length)
    expect(ctl.getInterimRange()).toBeNull()
    expect(ctl.isActive()).toBe(false)
  })

  describe('end con mic', () => {
    test('parseDictationRequest acepta mic y rechaza uno no válido', () => {
      expect(parseDictationRequest({ op: 'end', id: 'd1', final: 'x', mic: 'movil' })).toMatchObject({ mic: 'movil' })
      expect(parseDictationRequest({ op: 'end', id: 'd1', mic: 3 })).toBe('mic must be a short string')
      expect(parseDictationRequest({ op: 'end', id: 'd1', final: 'x' })).not.toHaveProperty('mic')
    })
    test('el observador recibe el mic de la toma', () => {
      const { ctl } = setup()
      const got: Array<[string, string | undefined]> = []
      ctl.setObserver({ onBegin: () => {}, onEnd: (t, m) => (got.push([t, m]), true), onClose: () => {} })
      ctl.handle(req('begin'))
      ctl.handle(req('end', { final: 'hola', mic: 'movil' }))
      ctl.handle(req('begin', { id: 'd2' }))
      ctl.handle(req('end', { id: 'd2', final: 'adiós' }))
      expect(got).toEqual([['hola', 'movil'], ['adiós', undefined]])
    })
  })

  describe('end con submit', () => {
    const tick = () => new Promise(r => setTimeout(r, 0))
    const saved = process.env.FNHARNESS_DICTATION_AUTOSEND
    afterEach(() => {
      if (saved === undefined) delete process.env.FNHARNESS_DICTATION_AUTOSEND
      else process.env.FNHARNESS_DICTATION_AUTOSEND = saved
    })

    test('submit:true envía el prompt (lo dictado más lo tecleado) como Enter', async () => {
      const { prompt, ctl } = setup('antes ', 6)
      ctl.handle(req('begin'))
      ctl.handle(req('update', { committed: 'hola', interim: 'mun' }))
      expect(ctl.handle(req('end', { final: 'Hola, mundo.', submit: true }))).toEqual({ ok: true, submitted: true })
      await tick()
      expect(prompt.sent).toEqual(['antes Hola, mundo.'])
      expect(prompt.input).toBe('')
      expect(ctl.isActive()).toBe(false)
    })

    test('sin submit, o con submit:false, solo escribe', async () => {
      const { prompt, ctl } = setup()
      ctl.handle(req('begin'))
      ctl.handle(req('end', { final: 'uno' }))
      ctl.handle(req('begin', { id: 'd2' }))
      ctl.handle(req('end', { id: 'd2', final: 'dos', submit: false }))
      await tick()
      expect(prompt.sent).toEqual([])
      expect(prompt.input).toBe('uno dos')
    })

    test('nunca envía si el prompt queda vacío', async () => {
      const { prompt, ctl } = setup()
      ctl.handle(req('begin'))
      ctl.handle(req('update', { committed: 'ruido' }))
      expect(ctl.handle(req('end', { final: '', submit: true }))).toEqual({ ok: true })
      ctl.handle(req('begin', { id: 'd2' }))
      expect(ctl.handle(req('end', { id: 'd2', final: '   ', submit: true }))).toEqual({ ok: true })
      await tick()
      expect(prompt.sent).toEqual([])
    })

    test('FNHARNESS_DICTATION_AUTOSEND=0 ignora el submit', async () => {
      process.env.FNHARNESS_DICTATION_AUTOSEND = '0'
      const { prompt, ctl } = setup()
      ctl.handle(req('begin'))
      expect(ctl.handle(req('end', { final: 'hola', submit: true }))).toEqual({ ok: true })
      await tick()
      expect(prompt.sent).toEqual([])
      expect(prompt.input).toBe('hola')
    })

    test('un prompt sin submit() registrado solo escribe', () => {
      const { prompt, ctl } = setup()
      prompt.io.submit = undefined
      ctl.handle(req('begin'))
      expect(ctl.handle(req('end', { final: 'hola', submit: true }))).toEqual({ ok: true })
      expect(prompt.input).toBe('hola')
    })

    test('parseo: submit debe ser booleano', () => {
      expect(parseDictationRequest({ op: 'end', id: 'a', submit: true })).toEqual({ type: 'dictation', op: 'end', id: 'a', submit: true })
      expect(parseDictationRequest({ op: 'end', id: 'a', submit: 'si' })).toBe('submit must be a boolean')
      expect(parseDictationRequest({ op: 'end', id: 'a', submit: null })).toEqual({ type: 'dictation', op: 'end', id: 'a' })
    })
  })

  test('end reconcilia cuando el final difiere de lo mostrado', () => {
    const { prompt, ctl } = setup()
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'vamos a ver', interim: 'ano' }))
    ctl.handle(req('end', { final: 'vamos a verano' }))
    expect(prompt.input).toBe('vamos a verano')
  })

  test('end sin final promueve lo que se veía', () => {
    const { prompt, ctl } = setup()
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'hola', interim: 'mundo' }))
    ctl.handle(req('end'))
    expect(prompt.input).toBe('hola mundo')
    expect(ctl.getInterimRange()).toBeNull()
  })

  test('end con final vacío quita el bloque', () => {
    const { prompt, ctl } = setup('a b', 2)
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'ruido' }))
    ctl.handle(req('end', { final: '' }))
    expect(prompt.input).toBe('a b')
  })

  test('cancel quita el bloque y restaura el prompt', () => {
    const { prompt, ctl } = setup('a b', 2)
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'hola', interim: 'mu' }))
    expect(ctl.handle(req('cancel'))).toEqual({ ok: true })
    expect(prompt.input).toBe('a b')
    expect(prompt.cursor).toBe(2)
    expect(ctl.getInterimRange()).toBeNull()
    expect(ctl.isActive()).toBe(false)
  })

  test('sin begin, o con otro id, se rechaza', () => {
    const { ctl } = setup()
    expect(ctl.handle(req('update', { committed: 'x' }))).toMatchObject({ ok: false, error: 'no active dictation' })
    ctl.handle(req('begin'))
    expect(ctl.handle(parseDictationRequest({ op: 'update', id: 'otro', committed: 'x' }) as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('mismatch'),
    })
  })

  test('un begin nuevo cierra el anterior dejando su texto', () => {
    const { prompt, ctl } = setup()
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'uno', interim: 'dos' }))
    ctl.handle(parseDictationRequest({ op: 'begin', id: 'd2' }) as never)
    expect(prompt.input).toBe('uno dos')
    expect(ctl.getInterimRange()).toBeNull()
    ctl.handle(parseDictationRequest({ op: 'update', id: 'd2', committed: 'tres' }) as never)
    expect(prompt.input).toBe('uno dos tres')
  })

  describe('conflicto con tecleo manual', () => {
    test('si la persona teclea, el siguiente update termina el dictado y no pierde lo suyo', () => {
      const { prompt, ctl } = setup()
      ctl.handle(req('begin'))
      ctl.handle(req('update', { committed: 'hola', interim: 'mun' }))
      prompt.type('hola mun!!')
      const r = ctl.handle(req('update', { committed: 'hola mundo' }))
      expect(r).toMatchObject({ ok: false, ended: true, error: 'user-edit' })
      expect(prompt.input).toBe('hola mun!!')
      expect(ctl.isActive()).toBe(false)
      expect(ctl.getInterimRange()).toBeNull()
    })

    test('syncInput apaga el tenue en cuanto se teclea, sin esperar a una petición', () => {
      const { prompt, ctl } = setup()
      ctl.handle(req('begin'))
      ctl.handle(req('update', { committed: 'hola', interim: 'mun' }))
      expect(ctl.getInterimRange()).not.toBeNull()
      prompt.type('hola munx')
      expect(ctl.syncInput()).toBe(false)
      expect(ctl.getInterimRange()).toBeNull()
      expect(prompt.input).toBe('hola munx')
    })

    test('syncInput no molesta si el prompt es el que escribió el dictado', () => {
      const { ctl } = setup()
      ctl.handle(req('begin'))
      ctl.handle(req('update', { committed: 'hola', interim: 'mun' }))
      expect(ctl.syncInput()).toBe(true)
      expect(ctl.getInterimRange()).not.toBeNull()
    })

    test('enviar el prompt (se vacía) termina el dictado; end posterior no reescribe nada', () => {
      const { prompt, ctl } = setup()
      ctl.handle(req('begin'))
      ctl.handle(req('update', { committed: 'hola' }))
      prompt.type('')
      const r = ctl.handle(req('end', { final: 'hola mundo' }))
      expect(r).toMatchObject({ ok: false, ended: true })
      expect(prompt.input).toBe('')
    })

    test('mover el cursor sin teclear no es conflicto', () => {
      const { prompt, ctl } = setup()
      ctl.handle(req('begin'))
      ctl.handle(req('update', { committed: 'hola' }))
      prompt.cursor = 0
      expect(ctl.handle(req('update', { committed: 'hola mundo' }))).toEqual({ ok: true })
      expect(prompt.input).toBe('hola mundo')
    })
  })

  test('caduca si quien dicta desaparece, dejando el texto', async () => {
    const prompt = fakePrompt()
    const ctl = new DictationController({ ttlMs: 20 })
    ctl.registerHost(prompt.io)
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'hola', interim: 'mun' }))
    await new Promise(r => setTimeout(r, 60))
    expect(ctl.isActive()).toBe(false)
    expect(ctl.getInterimRange()).toBeNull()
    expect(prompt.input).toBe('hola mun')
    expect(ctl.handle(req('update', { committed: 'x' }))).toMatchObject({ ok: false, error: 'expired', ended: true })
  })

  test('sin prompt registrado todo falla salvo status', () => {
    const ctl = new DictationController()
    expect(ctl.handle(req('begin'))).toMatchObject({ ok: false })
    expect(ctl.handle(req('status'))).toEqual({ ok: true, ready: false, dictating: false, idle: false })
  })

  test('status refleja si hay dictado y si el modelo está libre', () => {
    const { prompt, ctl } = setup()
    expect(ctl.handle(req('status'))).toEqual({ ok: true, ready: true, dictating: false, idle: true })
    prompt.idle = false
    ctl.handle(req('begin'))
    expect(ctl.handle(req('status'))).toEqual({ ok: true, ready: true, dictating: true, idle: false })
  })

  test('avisa a los suscriptores solo cuando cambia el tramo tenue', () => {
    const { ctl } = setup()
    let n = 0
    const off = ctl.subscribe(() => n++)
    ctl.handle(req('begin'))
    ctl.handle(req('update', { committed: 'hola', interim: 'mu' }))
    expect(n).toBe(1)
    ctl.handle(req('update', { committed: 'hola', interim: 'mu' }))
    expect(n).toBe(1)
    ctl.handle(req('end', { final: 'hola mundo' }))
    expect(n).toBe(2)
    off()
  })
})

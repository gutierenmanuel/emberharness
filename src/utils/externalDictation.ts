/**
 * Dictado externo: otro proceso de la misma máquina (p. ej. el asistente de voz
 * «chati») escribe en el prompt de esta sesión por su socket UDS, con texto
 * definitivo (`committed`, estilo normal) y texto provisional (`interim`, gris
 * tenue). Protocolo y semántica: docs/EXTERNAL_DICTATION.md.
 *
 * Este módulo no sabe nada de React ni del socket:
 *  - las funciones puras (`parseDictationRequest`, `composeDictationBlock`)
 *    deciden qué texto va en el prompt y qué tramo se pinta tenue;
 *  - `DictationController` guarda el dictado activo y lo aplica a un prompt
 *    abstracto (`DictationIO`). El REPL registra el prompt real con
 *    `externalDictation.registerHost(...)` y el servidor UDS le pasa las
 *    peticiones.
 *
 * La inserción sigue el mismo esquema que el dictado nativo
 * (useVoiceIntegration.tsx): al `begin` se fija el texto antes del cursor
 * (`prefix`) y después (`suffix`); cada `update` reconstruye
 * `prefix + bloque + suffix` desde cero, así las correcciones de palabras ya
 * mostradas no dejan restos. Como allí, `lastSet` recuerda lo último escrito por
 * el dictado: si el prompt ya no coincide, la persona tecleó o envió, y el
 * dictado se da por terminado dejando el texto como esté.
 */

export type DictationOp = 'begin' | 'update' | 'end' | 'cancel' | 'status'

export type DictationRequest = {
  type: 'dictation'
  op: DictationOp
  id?: string
  committed?: string
  interim?: string
  /** Solo en `end`; si falta, el bloque se queda como se veía. */
  final?: string
  /** Solo en `end`: enviar el prompt como si la persona pulsara Enter (si queda con texto). */
  submit?: boolean
  /**
   * Solo en `end`: micrófono de origen de la toma (p. ej. `movil`, el asistente del teléfono). Lo usa el modo
   * `ptt` como `mic` del mensaje de voz; con un micrófono remoto la respuesta no se dice por el PC.
   */
  mic?: string
}

export type InterimRange = { start: number; end: number }

export type DictationReply = {
  ok: boolean
  error?: string
  /** El dictado ya no está activo (fin por edición manual, caducidad o cancelación). */
  ended?: boolean
  [key: string]: unknown
}

/** Prompt real (o uno falso en los tests) sobre el que se escribe. */
export type DictationIO = {
  getInput: () => string
  /** Posición del cursor en el prompt (se usa solo en `begin`). */
  getCursor: () => number
  setInputWithCursor: (value: string, cursor: number) => void
  /** No hay una consulta del modelo en curso. */
  isIdle: () => boolean
  /** Envía `text` como si la persona lo hubiera escrito y pulsado Enter (el prompt se vacía). Opcional. */
  submit?: (text: string) => void | Promise<void>
}

/**
 * Quien observa las tomas de dictado de la sesión (el modo escucha `ptt`, voiceListenRuntime.ts): la persona
 * pulsa para hablar, chati dicta por el socket y, al cerrar la toma, la frase se envía sola en vez de quedarse
 * en el prompt.
 */
export type DictationObserver = {
  /** Se abrió una toma (`begin`). */
  onBegin: () => void
  /**
   * Llega el `end` con texto no vacío (lo dictado, sin el prefijo ni el sufijo que la persona tuviera en el
   * prompt). Si devuelve true, el observador se queda con la frase (la envía): el bloque se quita del prompt y
   * lo que la persona hubiera escrito alrededor queda intacto. Con false, el `end` actúa como siempre.
   */
  onEnd: (text: string, mic?: string) => boolean
  /** La toma terminó por cualquier motivo (`end`, `cancel`, edición manual, caducidad, otro `begin`). */
  onClose: () => void
}

const MAX_TEXT_CHARS = 100_000
const MAX_ID_CHARS = 200

/** Valida una petición ya decodificada; devuelve la petición o un motivo de rechazo. */
export function parseDictationRequest(d: Record<string, unknown>): DictationRequest | string {
  const op = d.op
  if (op !== 'begin' && op !== 'update' && op !== 'end' && op !== 'cancel' && op !== 'status') {
    return `unsupported dictation op: ${String(op)}`
  }
  if (op === 'status') return { type: 'dictation', op }
  if (typeof d.id !== 'string' || d.id.length === 0 || d.id.length > MAX_ID_CHARS) {
    return 'id must be a non-empty string'
  }
  const req: DictationRequest = { type: 'dictation', op, id: d.id }
  for (const key of ['committed', 'interim', 'final'] as const) {
    const v = d[key]
    if (v === undefined || v === null) continue
    if (typeof v !== 'string') return `${key} must be a string`
    if (v.length > MAX_TEXT_CHARS) return `${key} too large`
    req[key] = v
  }
  if (d.submit !== undefined && d.submit !== null) {
    if (typeof d.submit !== 'boolean') return 'submit must be a boolean'
    req.submit = d.submit
  }
  if (d.mic !== undefined && d.mic !== null) {
    if (typeof d.mic !== 'string' || d.mic.length > 32) return 'mic must be a short string'
    if (d.mic) req.mic = d.mic
  }
  return req
}

/**
 * Une el texto definitivo y el provisional de un bloque de dictado con un único
 * espacio entre ambos si hace falta. `interimOffset` es dónde empieza el
 * provisional dentro de `text`. Lo usan el dictado externo y el dictado nativo
 * (useVoiceIntegration) para pintar igual lo definitivo y lo tenue.
 */
export function joinDictationText(committed: string, interim: string): { text: string; interimOffset: number } {
  const sep = committed.length > 0 && interim.length > 0 && !/\s$/.test(committed) && !/^\s/.test(interim) ? ' ' : ''
  return { text: committed + sep + interim, interimOffset: committed.length + sep.length }
}

export type DictationBlock = {
  /** Contenido completo del prompt: prefix + bloque + suffix, con los espacios necesarios. */
  value: string
  /** Cursor justo detrás del texto dictado (antes del suffix). */
  cursor: number
  /** Tramo provisional (tenue) dentro de `value`, o null si no hay. */
  interimRange: InterimRange | null
}

/**
 * Compone el prompt para un bloque de dictado. Reglas de espacios: se añade un
 * espacio entre prefijo y texto, entre `committed` e `interim`, y entre texto y
 * sufijo solo cuando los dos lados son no-blancos; nunca se duplica uno que ya
 * esté.
 */
export function composeDictationBlock(
  prefix: string,
  suffix: string,
  committed: string,
  interim: string,
): DictationBlock {
  const { text, interimOffset } = joinDictationText(committed, interim)
  const lead = prefix.length > 0 && text.length > 0 && !/\s$/.test(prefix) && !/^\s/.test(text) ? ' ' : ''
  const trail = suffix.length > 0 && text.length > 0 && !/^\s/.test(suffix) && !/\s$/.test(text) ? ' ' : ''
  const textStart = prefix.length + lead.length
  const interimStart = textStart + interimOffset
  return {
    value: prefix + lead + text + trail + suffix,
    cursor: textStart + text.length,
    interimRange: interim.length > 0 ? { start: interimStart, end: interimStart + interim.length } : null,
  }
}

type ActiveDictation = {
  id: string
  prefix: string
  suffix: string
  committed: string
  interim: string
  /** Último valor del prompt escrito por el dictado (guarda contra edición manual). */
  lastSet: string
}

const DEFAULT_TTL_MS = 30_000

function ttlFromEnv(): number {
  const n = Number(process.env.FNHARNESS_DICTATION_TTL_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TTL_MS
}

export class DictationController {
  private io: DictationIO | null = null
  private active: ActiveDictation | null = null
  /** Último dictado terminado por la persona o por caducidad, para dar un error claro. */
  private lastEnded: { id: string; reason: string } | null = null
  private range: InterimRange | null = null
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private ttlMs: number | null
  private observer: DictationObserver | null = null

  constructor(opts: { ttlMs?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? null
  }

  /** El REPL registra su prompt al montarse y lo retira (null) al desmontarse. */
  registerHost(io: DictationIO | null): void {
    if (this.io && this.io !== io) this.dropActive('host-changed')
    this.io = io
  }

  /** Pone (o quita, con null) el observador de tomas. Solo hay uno. */
  setObserver(obs: DictationObserver | null): void {
    this.observer = obs
  }

  hasHost(): boolean {
    return this.io !== null
  }

  /** Tramo tenue actual (referencia estable mientras no cambie), para useSyncExternalStore. */
  getInterimRange = (): InterimRange | null => this.range

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  isActive(): boolean {
    return this.active !== null
  }

  /** Id of the active dictation, or null. */
  activeId(): string | null {
    return this.active?.id ?? null
  }

  /** Current prompt text, or null when no prompt is registered. */
  hostInput(): string | null {
    return this.io ? this.io.getInput() : null
  }

  /** Estado propio del dictado para la consulta `status`. */
  status(): { ready: boolean; dictating: boolean; idle: boolean } {
    return { ready: this.io !== null, dictating: this.active !== null, idle: this.io ? this.io.isIdle() : false }
  }

  /**
   * Comprueba si la persona editó o envió el prompt desde la última escritura
   * del dictado. Si es así lo termina (el texto queda como esté, sin tenue).
   * Devuelve true si el dictado sigue vivo y consistente.
   */
  syncInput(): boolean {
    if (!this.active || !this.io) return this.active !== null
    if (this.io.getInput() !== this.active.lastSet) {
      this.dropActive('user-edit')
      return false
    }
    return true
  }

  handle(req: DictationRequest): DictationReply {
    if (req.op === 'status') return { ok: true, ...this.status() }
    if (!this.io) return { ok: false, error: 'no interactive prompt in this session' }
    const id = req.id as string
    switch (req.op) {
      case 'begin':
        return this.begin(id)
      case 'update':
        return this.update(id, req)
      case 'end':
        return this.end(id, req)
      case 'cancel':
        return this.cancel(id)
    }
  }

  private begin(id: string): DictationReply {
    const io = this.io as DictationIO
    // Un begin nuevo cierra el anterior dejando su texto como esté.
    if (this.active) this.dropActive('superseded')
    const input = io.getInput()
    const cursor = Math.max(0, Math.min(io.getCursor(), input.length))
    this.lastEnded = null
    this.active = {
      id,
      prefix: input.slice(0, cursor),
      suffix: input.slice(cursor),
      committed: '',
      interim: '',
      lastSet: input,
    }
    this.touch()
    this.setRange(null)
    this.notify(() => this.observer?.onBegin())
    return { ok: true }
  }

  /** Avisa al observador sin dejar que un fallo suyo rompa el dictado. */
  private notify<T>(fn: () => T): T | undefined {
    try {
      return fn()
    } catch {
      return undefined
    }
  }

  /** Verifica que `id` sea el dictado activo y que el prompt no haya cambiado. */
  private checkActive(id: string): DictationReply | null {
    if (!this.active) {
      if (this.lastEnded && this.lastEnded.id === id) {
        return { ok: false, error: this.lastEnded.reason, ended: true }
      }
      return { ok: false, error: 'no active dictation' }
    }
    if (this.active.id !== id) return { ok: false, error: `dictation id mismatch (active: ${this.active.id})` }
    if (!this.syncInput()) {
      return { ok: false, error: this.lastEnded?.reason ?? 'user-edit', ended: true }
    }
    return null
  }

  private update(id: string, req: DictationRequest): DictationReply {
    const bad = this.checkActive(id)
    if (bad) return bad
    const a = this.active as ActiveDictation
    // Cada update describe el bloque entero: lo que no venga se toma como vacío.
    a.committed = req.committed ?? ''
    a.interim = req.interim ?? ''
    this.write(a, a.committed, a.interim)
    this.touch()
    return { ok: true }
  }

  private end(id: string, req: DictationRequest): DictationReply {
    const bad = this.checkActive(id)
    if (bad) return bad
    const a = this.active as ActiveDictation
    const io = this.io as DictationIO
    const committed = req.final !== undefined ? req.final : a.committed
    const interim = req.final !== undefined ? '' : a.interim
    const said = joinDictationText(committed, interim).text.trim()
    if (said && this.observer && this.notify(() => this.observer?.onEnd(said, req.mic)) === true) {
      this.write(a, '', '') // la frase se envió: el prompt vuelve a lo que la persona tenía
      this.finish()
      return { ok: true, sent: true }
    }
    this.write(a, committed, interim)
    const value = a.lastSet
    this.finish()
    // `submit`: la persona acaba de dictar y quiere que se envíe sola, como con Enter. Nunca con el prompt vacío.
    // FNHARNESS_DICTATION_AUTOSEND=0 lo ignora desde este lado.
    if (req.submit === true && process.env.FNHARNESS_DICTATION_AUTOSEND !== '0' && value.trim() !== '' && io.submit) {
      const send = io.submit
      void Promise.resolve()
        .then(() => send(value))
        .catch(() => {})
      return { ok: true, submitted: true }
    }
    return { ok: true }
  }

  private cancel(id: string): DictationReply {
    const bad = this.checkActive(id)
    if (bad) return bad
    const a = this.active as ActiveDictation
    this.write(a, '', '')
    this.finish()
    return { ok: true }
  }

  /** Escribe el bloque en el prompt y anota lo escrito. */
  private write(a: ActiveDictation, committed: string, interim: string): void {
    const io = this.io as DictationIO
    const block = composeDictationBlock(a.prefix, a.suffix, committed, interim)
    a.lastSet = block.value
    io.setInputWithCursor(block.value, block.cursor)
    this.setRange(block.interimRange)
  }

  /** Termina el dictado sin tocar el prompt, recordando por qué. */
  private dropActive(reason: string): void {
    if (this.active) this.lastEnded = { id: this.active.id, reason }
    this.finish()
  }

  private finish(): void {
    const wasActive = this.active !== null
    this.active = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.setRange(null)
    if (wasActive) this.notify(() => this.observer?.onClose())
  }

  /** Rearma la caducidad: si quien dicta desaparece, el tenue no se queda para siempre. */
  private touch(): void {
    if (this.timer) clearTimeout(this.timer)
    const t = setTimeout(() => this.dropActive('expired'), this.ttlMs ?? ttlFromEnv())
    ;(t as { unref?: () => void }).unref?.()
    this.timer = t
  }

  private setRange(next: InterimRange | null): void {
    const cur = this.range
    if (cur === next) return
    if (cur && next && cur.start === next.start && cur.end === next.end) return
    this.range = next
    for (const cb of this.listeners) cb()
  }
}

/** Instancia única de la sesión. */
export const externalDictation = new DictationController()

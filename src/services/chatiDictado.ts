/**
 * Cliente HTTP del dictado de Chati (backend de voz `chati`).
 *
 * Chati es el servicio de voz local que graba todos los micrófonos y elige el
 * mejor. Mientras se mantiene Espacio, fnharness no captura audio: solo avisa a
 * Chati del inicio y del fin de la pulsación y Chati escribe el texto en el
 * prompt por el socket de dictado externo (`utils/externalDictation.ts`).
 *
 * Contrato (loopback, puerto `CHATI_PORT`, por defecto 8790):
 *  - `POST /v1/dictado/start` con `{"emberh_pid": <pid>}` devuelve
 *    `{"ok": true}` o `{"ok": false, "error": "ocupado"}`.
 *  - `POST /v1/dictado/stop` devuelve `{"ok": true, "text", "mic", "stt_ms"}`
 *    cuando el texto ya está entregado.
 *
 * Toda llamada lleva timeout explícito y nunca lanza: devuelve un resultado
 * con `ok: false` y un motivo, para que quien llama pueda caer al backend vozlab.
 */

export const DEFAULT_CHATI_PORT = 8790
export const CHATI_START_TIMEOUT_MS = 2_000
export const CHATI_STOP_TIMEOUT_MS = 40_000

/** Mensaje corto que ve la persona cuando Chati no está disponible. */
export const CHATI_UNAVAILABLE_MESSAGE =
  'Chati no responde: dictado no disponible'

export type ChatiStartResult =
  | { ok: true }
  | { ok: false; error: string }

export type ChatiStopResult =
  | { ok: true; text: string; mic?: string; sttMs?: number }
  | { ok: false; error: string }

/** URL base de Chati (`CHATI_PORT` cambia el puerto). */
export function getChatiBaseUrl(): string {
  const raw = process.env.CHATI_PORT?.trim()
  const port = raw && /^\d+$/.test(raw) ? Number(raw) : DEFAULT_CHATI_PORT
  return `http://127.0.0.1:${String(port)}`
}

type PostResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: string }

async function postJson(
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<PostResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`${getChatiBaseUrl()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    let parsed: unknown
    try {
      parsed = await res.json()
    } catch {
      return { ok: false, error: `respuesta no válida (HTTP ${String(res.status)})` }
    }
    if (parsed === null || typeof parsed !== 'object') {
      return { ok: false, error: `respuesta no válida (HTTP ${String(res.status)})` }
    }
    return { ok: true, body: parsed as Record<string, unknown> }
  } catch (err) {
    if (controller.signal.aborted) {
      return { ok: false, error: `timeout de ${String(timeoutMs)} ms` }
    }
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    clearTimeout(timer)
  }
}

/** Pide a Chati que empiece a grabar el dictado de la sesión `pid`. */
export async function chatiStart(
  pid: number = process.pid,
  fetchImpl: typeof fetch = fetch,
): Promise<ChatiStartResult> {
  const r = await postJson(
    '/v1/dictado/start',
    { emberh_pid: pid },
    CHATI_START_TIMEOUT_MS,
    fetchImpl,
  )
  if (!r.ok) return r
  if (r.body.ok === true) return { ok: true }
  const error = typeof r.body.error === 'string' ? r.body.error : 'rechazado'
  return { ok: false, error }
}

/** Pide a Chati que pare; resuelve cuando el texto ya está entregado. */
export async function chatiStop(
  fetchImpl: typeof fetch = fetch,
): Promise<ChatiStopResult> {
  const r = await postJson('/v1/dictado/stop', {}, CHATI_STOP_TIMEOUT_MS, fetchImpl)
  if (!r.ok) return r
  if (r.body.ok !== true) {
    const error = typeof r.body.error === 'string' ? r.body.error : 'rechazado'
    return { ok: false, error }
  }
  return {
    ok: true,
    text: typeof r.body.text === 'string' ? r.body.text : '',
    mic: typeof r.body.mic === 'string' ? r.body.mic : undefined,
    sttMs: typeof r.body.stt_ms === 'number' ? r.body.stt_ms : undefined,
  }
}

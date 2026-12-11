#!/usr/bin/env bun
/**
 * Cliente de prueba del dictado externo (docs/EXTERNAL_DICTATION.md).
 *
 *   bun scripts/dictation_send.ts sessions
 *       Consulta `status` a cada socket de /tmp/fnharness-socks y lista las sesiones
 *       (la de más abajo es la que tuvo el foco más recientemente).
 *   bun scripts/dictation_send.ts <pid|ruta.sock> status
 *   bun scripts/dictation_send.ts <pid|ruta.sock> begin  --id d1
 *   bun scripts/dictation_send.ts <pid|ruta.sock> update --id d1 --committed "hola" --interim "mun"
 *   bun scripts/dictation_send.ts <pid|ruta.sock> end    --id d1 --final "Hola, mundo."
 *   bun scripts/dictation_send.ts <pid|ruta.sock> cancel --id d1
 *   bun scripts/dictation_send.ts <pid|ruta.sock> demo   [--delay 700]
 *       begin, dos updates provisionales (el segundo corrige al primero), un update
 *       con parte definitiva y end, con pausas entre pasos.
 */
import { readdirSync } from 'fs'
import { createConnection } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'

const SOCK_DIR = join(tmpdir(), 'fnharness-socks')

export function resolveSocket(target: string): string {
  return /^\d+$/.test(target) ? join(SOCK_DIR, `${target}.sock`) : target
}

/** Una petición por conexión: una línea JSON de ida, una de vuelta. */
export function sendDictation(socket: string, payload: Record<string, unknown>, timeoutMs = 3000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const conn = createConnection(socket)
    let buf = ''
    const timer = setTimeout(() => {
      conn.destroy()
      reject(new Error('timeout'))
    }, timeoutMs)
    conn.on('connect', () => conn.write(JSON.stringify({ type: 'dictation', ...payload }) + '\n'))
    conn.on('data', c => (buf += c.toString()))
    conn.on('end', () => {
      clearTimeout(timer)
      try {
        resolve(JSON.parse(buf))
      } catch {
        reject(new Error(`respuesta ilegible: ${buf}`))
      }
    })
    conn.on('error', e => {
      clearTimeout(timer)
      reject(e)
    })
  })
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function main(): Promise<void> {
  const [target, op, ...rest] = process.argv.slice(2)
  if (!target) {
    console.error('uso: dictation_send.ts sessions | <pid|socket> <status|begin|update|end|cancel|demo> [--id x] [--committed t] [--interim t] [--final t]')
    process.exit(2)
  }
  if (target === 'sessions') {
    const rows: Record<string, unknown>[] = []
    for (const f of readdirSync(SOCK_DIR).filter(f => f.endsWith('.sock'))) {
      const socket = join(SOCK_DIR, f)
      try {
        rows.push({ socket, ...(await sendDictation(socket, { op: 'status' }, 1500)) })
      } catch {
        // socket huérfano: la sesión ya no existe
      }
    }
    rows.sort((a, b) => Number(a.focusedAt ?? 0) - Number(b.focusedAt ?? 0))
    for (const r of rows) console.log(JSON.stringify(r))
    return
  }
  const socket = resolveSocket(target)
  const id = flag(rest, 'id') ?? 'cli'
  if (op === 'demo') {
    const delay = Number(flag(rest, 'delay') ?? 700)
    const steps: Record<string, unknown>[] = [
      { op: 'begin', id },
      { op: 'update', id, committed: '', interim: 'hola que' },
      { op: 'update', id, committed: 'Hola, qué', interim: 'tal estás' },
      { op: 'update', id, committed: 'Hola, qué tal', interim: 'estás hoy' },
      { op: 'end', id, final: 'Hola, ¿qué tal estás hoy?' },
    ]
    for (const s of steps) {
      console.log(JSON.stringify(s), '->', JSON.stringify(await sendDictation(socket, s)))
      await sleep(delay)
    }
    return
  }
  const payload: Record<string, unknown> = { op, id }
  for (const k of ['committed', 'interim', 'final']) {
    const v = flag(rest, k)
    if (v !== undefined) payload[k] = v
  }
  if (op === 'status') delete payload.id
  console.log(JSON.stringify(await sendDictation(socket, payload)))
}

if (import.meta.main) {
  main().catch(e => {
    console.error(String(e?.message ?? e))
    process.exit(1)
  })
}

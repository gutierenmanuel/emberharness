import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  type AliasRecord,
  formatUnknownAlias,
  looksLikeAlias,
  parseDurableAliases,
  resolveAliasToSession,
  resolveResumeAlias,
} from './sessionAliasResume.js'

const A = 'a9bbc836-7c8b-4ebe-b1ff-c6cf82b35c7b'
const B = '11111111-2222-4333-8444-555555555555'
const C = '99999999-aaaa-4bbb-8ccc-dddddddddddd'

const rec = (sessionId: string, animal: string, adjective: string, emoji = ''): AliasRecord => ({
  sessionId,
  animal,
  adjective,
  emoji,
  alias: `${animal} ${adjective}`,
})

describe('resolveAliasToSession', () => {
  const records = [rec(A, 'pulpo', 'verde', '🐙'), rec(B, 'pulpo', 'verde', '🐙'), rec(C, 'zorro', 'rojo', '🦊')]

  test('picks the most recent session among repeated aliases', () => {
    const r = resolveAliasToSession('pulpo verde', records, new Map([[A, 100], [B, 200], [C, 300]]))
    expect(r).toEqual({ kind: 'ok', sessionId: B, alias: 'pulpo verde', candidates: 2 })
    const r2 = resolveAliasToSession('pulpo verde', records, new Map([[A, 500], [B, 200]]))
    expect(r2.kind === 'ok' && r2.sessionId).toBe(A)
  })

  test('accepts hyphen, emoji, case and accents', () => {
    const act = new Map([[A, 1]])
    for (const ref of ['pulpo-verde', '🐙 pulpo verde', 'PULPO Verde', '  Pulpo   verde ']) {
      const r = resolveAliasToSession(ref, [records[0]!], act)
      expect(r.kind).toBe('ok')
    }
    const jabali = [rec(A, 'jabalí', 'marrón', '🐗')]
    expect(resolveAliasToSession('jabali marron', jabali, new Map()).kind).toBe('ok')
  })

  test('unknown alias lists recent distinct aliases, newest first', () => {
    const r = resolveAliasToSession('gato negro', records, new Map([[A, 100], [B, 200], [C, 300]]))
    expect(r.kind).toBe('none')
    if (r.kind === 'none') expect(r.available).toEqual(['🦊 zorro rojo', '🐙 pulpo verde'])
  })

  test('formatUnknownAlias names the ref and the options', () => {
    const msg = formatUnknownAlias('gato negro', ['🦊 zorro rojo'])
    expect(msg).toContain('gato negro')
    expect(msg).toContain('🦊 zorro rojo')
    expect(formatUnknownAlias('gato negro', [], '/resume')).toContain('/resume <session id>')
  })
})

describe('looksLikeAlias', () => {
  test('alias shaped vs free text', () => {
    expect(looksLikeAlias('pulpo verde')).toBe(true)
    expect(looksLikeAlias('pulpo-verde')).toBe(true)
    expect(looksLikeAlias('🐙 pulpo verde')).toBe(true)
    expect(looksLikeAlias('bug')).toBe(false)
    expect(looksLikeAlias('')).toBe(false)
    expect(looksLikeAlias('arreglar el bug del login ahora')).toBe(false)
  })
})

describe('parseDurableAliases', () => {
  test('keeps valid entries only', () => {
    const recs = parseDurableAliases({
      [A]: { alias: 'pulpo verde', animal: 'pulpo', adjective: 'verde', emoji: '🐙' },
      'not-a-uuid': { alias: 'x y', animal: 'x' },
      [B]: { alias: 3 },
    })
    expect(recs.map(r => r.sessionId)).toEqual([A])
    expect(parseDurableAliases(null)).toEqual([])
    expect(parseDurableAliases([1])).toEqual([])
  })
})

describe('resolveResumeAlias (disk)', () => {
  test('durable store + transcripts mtime; ignores records without transcript', () => {
    const cfg = mkdtempSync(join(tmpdir(), 'fnh-alias-'))
    mkdirSync(join(cfg, 'projects', '-p1'), { recursive: true })
    mkdirSync(join(cfg, 'projects', '-p2'), { recursive: true })
    writeFileSync(
      join(cfg, 'session-aliases.json'),
      JSON.stringify({
        [A]: { alias: 'pulpo verde', animal: 'pulpo', adjective: 'verde', emoji: '🐙' },
        [B]: { alias: 'pulpo verde', animal: 'pulpo', adjective: 'verde', emoji: '🐙', cwd: '/p2' },
        [C]: { alias: 'pulpo verde', animal: 'pulpo', adjective: 'verde', emoji: '🐙' },
      }),
    )
    const oldT = new Date('2026-01-01T00:00:00Z')
    const newT = new Date('2026-06-01T00:00:00Z')
    writeFileSync(join(cfg, 'projects', '-p1', `${A}.jsonl`), '{}\n')
    utimesSync(join(cfg, 'projects', '-p1', `${A}.jsonl`), oldT, oldT)
    writeFileSync(join(cfg, 'projects', '-p2', `${B}.jsonl`), '{}\n')
    utimesSync(join(cfg, 'projects', '-p2', `${B}.jsonl`), newT, newT)
    // C has no transcript on disk.
    const r = resolveResumeAlias('pulpo-verde', cfg, { runtimeDir: cfg })
    expect(r.kind === 'ok' && r.sessionId).toBe(B)
    expect(r.kind === 'ok' && r.cwd).toBe('/p2')
  })

  test('live session joins registry and sessions/<pid>.json', () => {
    const cfg = mkdtempSync(join(tmpdir(), 'fnh-alias-'))
    mkdirSync(join(cfg, 'projects', '-p1'), { recursive: true })
    mkdirSync(join(cfg, 'sessions'), { recursive: true })
    writeFileSync(join(cfg, 'projects', '-p1', `${A}.jsonl`), '{}\n')
    writeFileSync(join(cfg, 'sessions', '4242.json'), JSON.stringify({ pid: 4242, sessionId: A }))
    writeFileSync(
      join(cfg, 'fnharness-session-names.json'),
      JSON.stringify({ '4242': { animal: 'pulpo', adjective: 'verde', emoji: '🐙', alias: 'pulpo verde', start: '77' } }),
    )
    const r = resolveResumeAlias('pulpo verde', cfg, { runtimeDir: cfg, startTicks: () => '77' })
    expect(r.kind === 'ok' && r.sessionId).toBe(A)
  })
})

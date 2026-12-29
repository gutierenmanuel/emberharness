import { describe, expect, test } from 'bun:test'
import { nowText } from '../../components/CommandCost.js'
import type { ProcSample, WaitKind } from '../../utils/commandMetrics.js'
import type { LiveCommand } from '../../utils/liveCommands.js'
import { summaryText, treeLines } from './procesos.js'

const doing = (waitingOn: WaitKind, waitingProc: string, pid = 1) => ({ waitingOn, waitingProc, pid })
const command = (waitingOn: WaitKind) => ({ now: doing(waitingOn, 'x') }) as LiveCommand

test('dice en una frase si trabaja o a qué espera', () => {
  expect(nowText(doing('cpu', 'tsc'))).toBe('trabajando (tsc)')
  expect(nowText(doing('red', 'adb'))).toBe('esperando red (adb)')
  expect(nowText(doing('pausa', 'sleep'))).toBe('en pausa (sleep)')
  expect(nowText(doing('pausa', 'python3'))).toBe('en pausa (python3)')
  expect(nowText(doing('otro', 'java'))).toBe('esperando (java)')
})

test('el resumen cuenta cuántos trabajan y cuántos esperan', () => {
  expect(summaryText({ sessions: 12, commands: [command('cpu'), command('red'), command('pausa')] })).toBe(
    '3 comandos en marcha: 1 trabaja y 2 esperan',
  )
  expect(summaryText({ sessions: 1, commands: [command('red')] })).toBe('1 comando en marcha: 1 espera')
  expect(summaryText({ sessions: 1, commands: [] })).toContain('Ningún comando en marcha en 1 sesión abierta')
})

describe('procesos de un comando', () => {
  const proc = (pid: number, parent: number, name: string, leaf: boolean, kind: WaitKind = 'otro'): ProcSample => ({
    pid,
    parent,
    name,
    kind,
    cpuMs: 0,
    ownCpuMs: 0,
    rss: 0,
    leaf,
  })
  test('cada hijo va debajo de su padre y solo hablan los que no tienen hijos', () => {
    const procs = [proc(30, 20, 'adb', true, 'red'), proc(10, 0, 'zsh', false), proc(20, 10, 'timeout', false)]
    expect(treeLines({ procs, now: doing('red', 'adb', 30) })).toEqual([
      { pid: 10, name: 'zsh', depth: 0, kind: undefined },
      { pid: 20, name: 'timeout', depth: 1, kind: undefined },
      { pid: 30, name: 'adb', depth: 2, kind: 'red' },
    ])
  })
  test('el que explica el comando lleva el mismo estado que la fila', () => {
    const procs = [proc(10, 0, 'zsh', false), proc(11, 10, 'tsc', true, 'red')]
    expect(treeLines({ procs, now: doing('cpu', 'tsc', 11) })[1]).toMatchObject({ name: 'tsc', kind: 'cpu' })
  })
})

import { describe, expect, test } from 'bun:test'
import * as React from 'react'
import type { CommandMetrics } from '../utils/commandMetrics.js'
import { createUserMessage, normalizeMessages } from '../utils/messages.js'
import { renderToString } from '../utils/staticRender.js'
import { CommandCost, commandCostText, commandMetricsOf, formatMs, groupCostText } from './CommandCost.js'

const base: CommandMetrics = {
  totalMs: 0, queueMs: 0, preHooksMs: 0, permissionMs: 0, execMs: 120, afterMs: 0, exitCode: 0, signal: null, samples: 1,
}
const MB = 1024 * 1024

describe('CommandCost', () => {
  test('formato del tiempo', () => {
    expect([40, 120, 8200, 59_990, 243_000, 3_720_000].map(formatMs)).toEqual(['40ms', '0.1s', '8.2s', '1m00s', '4m03s', '1h02m'])
  })

  test('uno rápido enseña poco; uno lento explica la espera', () => {
    expect(commandCostText({ ...base, cpuUserMs: 30, cpuSysMs: 10 })).toBe('0.1s · CPU 40ms')
    expect(
      commandCostText({
        ...base, execMs: 8200, cpuUserMs: 200, cpuSysMs: 128, memBytes: 340 * MB, diskWriteBytes: 20 * MB,
        waitingOn: 'red', waitingProc: 'curl', preHooksMs: 900, afterMs: 200,
      }),
    ).toBe('8.2s · CPU 0.3s (4%) · 340MB · disco 20MB · esperando red (curl) · hooks 1.1s')
  })

  test('si trabaja no dice que espera', () => {
    expect(commandCostText({ ...base, execMs: 5000, cpuUserMs: 4500, cpuSysMs: 0, waitingOn: 'red' })).not.toContain('esperando')
  })

  test('grupo de varios comandos', () => {
    expect(groupCostText([{ ...base, cpuUserMs: 100 }, { ...base, execMs: 3000, cpuUserMs: 900 }])).toBe(
      '2 comandos: 3.1s · CPU 1.0s · el más lento 3.0s',
    )
    expect(groupCostText([base, { ...base, execMs: 4000, waitingOn: 'red', waitingProc: 'curl' }])).toEndWith(
      'el más lento 4.0s, esperando red (curl)',
    )
  })

  test('se pinta, y sin medida no ocupa', async () => {
    expect((await renderToString(<CommandCost metrics={[base]} />, 80)).trim()).toBe('⎿  0.1s')
    expect((await renderToString(<CommandCost metrics={[]} />, 80)).trim()).toBe('')
  })

  test('la medida sobrevive a la normalización, solo en el resultado', () => {
    const message = createUserMessage({
      content: [
        { type: 'tool_result', tool_use_id: 'x', content: 'ok' },
        { type: 'text', text: 'nota' },
      ],
    })
    message.commandMetrics = base
    expect(normalizeMessages([message]).map(m => commandMetricsOf(m))).toEqual([base, undefined])
  })
})

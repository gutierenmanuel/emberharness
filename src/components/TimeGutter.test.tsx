import { describe, expect, test } from 'bun:test'
import * as React from 'react'
import { Box, Text } from '../ink.js'
import type { RenderableMessage } from '../types/message.js'
import { INTERRUPT_MESSAGE } from '../utils/messages.js'
import { renderToString } from '../utils/staticRender.js'
import { deltaFromPrevious, formatDelta, lastVisibleTime, messageTime } from './messageTime.js'
import { NestedTimeGutter, RunningDelta, TimeGutter } from './TimeGutter.js'

const timestamp = new Date(2026, 11, 28, 9, 5, 3).toISOString()
const msg = (type: string, block: unknown, extra = {}) =>
  ({ type, timestamp, message: { content: [block] }, ...extra }) as unknown as RenderableMessage

describe('messageTime', () => {
  test('persona, respuesta y herramientas llevan hora local HH:MM:SS', () => {
    expect(messageTime(msg('user', { type: 'text', text: 'hola' }))).toBe('09:05:03')
    expect(messageTime(msg('assistant', { type: 'text', text: 'hola' }))).toBe('09:05:03')
    expect(messageTime(msg('assistant', { type: 'tool_use', name: 'Bash' }))).toBe('09:05:03')
    expect(messageTime({ type: 'collapsed_read_search', timestamp } as unknown as RenderableMessage)).toBe('09:05:03')
    expect(messageTime({ type: 'grouped_tool_use', timestamp } as unknown as RenderableMessage)).toBe('09:05:03')
  })

  test('lo enviado mientras el modelo trabaja lleva la hora en que se envió', () => {
    const queued = (extra: object) =>
      ({ type: 'attachment', timestamp, attachment: { type: 'queued_command', prompt: 'x', commandMode: 'prompt', ...extra } }) as unknown as RenderableMessage
    expect(messageTime(queued({}))).toBe('09:05:03')
    expect(messageTime(queued({ queuedAt: new Date(2026, 11, 28, 9, 4, 50).toISOString() }))).toBe('09:04:50')
    expect(messageTime(queued({ commandMode: 'task-notification' }))).toBeNull()
    expect(messageTime(queued({ isMeta: true }))).toBeNull()
  })

  test('una imagen sola lleva hora; tras un texto cuelga de él', () => {
    const image = msg('user', { type: 'image', source: {} })
    expect(messageTime(image)).toBe('09:05:03')
    expect(messageTime(image, true)).toBeNull()
  })

  test('resultados, avisos y fechas rotas no llevan hora', () => {
    expect(messageTime(msg('user', { type: 'tool_result', tool_use_id: 'x' }))).toBeNull()
    expect(messageTime(msg('user', { type: 'text', text: INTERRUPT_MESSAGE }))).toBeNull()
    expect(messageTime(msg('user', { type: 'text', text: '<local-command-stdout>x</local-command-stdout>' }))).toBeNull()
    expect(messageTime(msg('assistant', { type: 'thinking', thinking: 'x' }))).toBeNull()
    expect(messageTime(msg('assistant', { type: 'text', text: 'x' }, { timestamp: 'nada' }))).toBeNull()
  })
})

describe('delta', () => {
  const at = (s: number) => new Date(2026, 11, 28, 9, 0, 0, s * 1000).toISOString()
  const said = (type: string, s: number) => msg(type, { type: 'text', text: 'x' }, { timestamp: at(s) })
  const tool = (s: number) => msg('assistant', { type: 'tool_use', name: 'Read' }, { timestamp: at(s) })
  const result = (s: number) => msg('user', { type: 'tool_result', tool_use_id: 'x' }, { timestamp: at(s) })
  const closed = () => false

  test('el contador en marcha arranca en la última hora visible', () => {
    const list = [said('user', 0), tool(5), result(40)]
    expect(lastVisibleTime(list, list.length, closed)?.toISOString()).toBe(at(5))
    expect(lastVisibleTime([result(1)], 1, closed)).toBeNull()
  })

  test('formato', () => {
    expect([0, 1, 59, 60, 243, 3599, 3720, 86400 * 2 + 3600 * 5].map(s => formatDelta(s))).toEqual([
      null, '+1s', '+59s', '+1m00s', '+4m03s', '+59m59s', '+1h02m', '+2d05h',
    ])
    expect(formatDelta(-3)).toBeNull()
  })

  test('cuenta desde la hora anterior, salta lo que no lleva hora y cuadra con los segundos que se ven', () => {
    const list = [said('user', 0), tool(4.9), result(40), said('assistant', 45.1)]
    expect(list.map((_, i) => deltaFromPrevious(list, i, closed)?.text)).toEqual([undefined, '+4s', undefined, '+41s'])
  })

  test('resalta lo lento, no lo que tarda la persona; hacia atrás no hay delta', () => {
    const list = [said('assistant', 100), said('user', 200), said('assistant', 230), said('assistant', 220)]
    expect(list.map((_, i) => deltaFromPrevious(list, i, closed))).toEqual([
      null, { text: '+1m40s', slow: false }, { text: '+30s', slow: true }, null,
    ])
  })

  test('tras un grupo desplegado cuenta desde su última herramienta', () => {
    const group = { type: 'collapsed_read_search', timestamp: at(10), messages: [tool(10), tool(25)] } as unknown as RenderableMessage
    const list = [group, said('assistant', 30)]
    expect(deltaFromPrevious(list, 1, closed)?.text).toBe('+20s')
    expect(deltaFromPrevious(list, 1, () => true)?.text).toBe('+5s')
  })
})

describe('TimeGutter', () => {
  const gutter = (time: string | null, child: React.ReactNode) => (
    <Box flexDirection="column">
      <Text>antes</Text>
      <TimeGutter time={time} contentWidth={34}>
        {child}
      </TimeGutter>
      <Text>después</Text>
    </Box>
  )
  const lines = async (node: React.ReactNode) =>
    (await renderToString(node, 40)).split('\n').map(l => l.trimEnd()).join('\n').trimEnd()

  test('la hora queda a la altura de la primera línea y no añade altura', async () => {
    const child = (
      <Box marginTop={1} flexDirection="column">
        <Text>● uno</Text>
        <Text>  dos</Text>
      </Box>
    )
    expect(await lines(gutter('09:05:03', child))).toBe('antes\n\n09:05:03 ● uno\n           dos\ndespués')
  })

  test('con una línea de modelo encima, la hora baja a la del mensaje', async () => {
    const node = (
      <Box flexDirection="column">
        <Text>antes</Text>
        <TimeGutter time="09:05:03" contentWidth={31} top={2}>
          <Box marginTop={1} flexDirection="column">
            <Text>modelo</Text>
            <Text>● uno</Text>
          </Box>
        </TimeGutter>
        <Text>después</Text>
      </Box>
    )
    expect(await lines(node)).toBe('antes\n\n         modelo\n09:05:03 ● uno\ndespués')
  })

  test('el delta va en la línea en blanco de encima, alineado a la derecha y sin añadir altura', async () => {
    const node = (child: React.ReactNode) => (
      <Box flexDirection="column">
        <Text>antes</Text>
        <TimeGutter time="09:05:03" delta={{ text: '+12s', slow: false }} contentWidth={31}>
          {child}
        </TimeGutter>
        <Text>después</Text>
      </Box>
    )
    expect(await lines(node(<Box marginTop={1}><Text>● uno</Text></Box>))).toBe('antes\n    +12s\n09:05:03 ● uno\ndespués')
    expect(await lines(node(null))).toBe('antes\ndespués')
  })

  test('el contador en marcha se pinta en la línea en blanco de debajo, sin ocupar altura', async () => {
    const node = (since: Date) => (
      <Box flexDirection="column">
        <Text>antes</Text>
        <RunningDelta since={since} />
        <Box marginTop={1}>
          <Text>spinner</Text>
        </Box>
      </Box>
    )
    expect(await lines(node(new Date(Date.now() - 243_000)))).toMatch(/^antes\n  \+4m0[34]s\nspinner$/)
    expect(await lines(node(new Date(Date.now() + 5000)))).toBe('antes\n\nspinner')
  })

  test('un mensaje que no pinta nada no deja hora ni línea en blanco', async () => {
    expect(await lines(gutter('09:05:03', null))).toBe('antes\ndespués')
  })

  test('sin hora el contenido queda alineado con el resto', async () => {
    expect(await lines(gutter(null, <Text>⎿ ok</Text>))).toBe('antes\n         ⎿ ok\ndespués')
  })

  test('cada herramienta de un grupo desplegado lleva su hora; sin columna alrededor, ninguna', async () => {
    const tool = (time: string, name: string) => (
      <NestedTimeGutter time={time}>
        <Box marginTop={1}>
          <Text>● {name}</Text>
        </Box>
      </NestedTimeGutter>
    )
    const group = (
      <Box flexDirection="column">
        {tool('09:05:03', 'Bash')}
        {tool('09:07:41', 'Read')}
      </Box>
    )
    expect(await lines(gutter('09:05:03', group))).toBe('antes\n\n09:05:03 ● Bash\n\n09:07:41 ● Read\ndespués')
    expect(await lines(group)).not.toContain('09:0')
  })
})

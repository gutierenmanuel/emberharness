import { describe, expect, test } from 'bun:test'
import * as React from 'react'
import { Box, Text } from '../ink.js'
import type { RenderableMessage } from '../types/message.js'
import { INTERRUPT_MESSAGE } from '../utils/messages.js'
import { renderToString } from '../utils/staticRender.js'
import { messageTime } from './messageTime.js'
import { NestedTimeGutter, TimeGutter } from './TimeGutter.js'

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

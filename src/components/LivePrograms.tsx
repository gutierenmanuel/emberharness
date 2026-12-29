import * as React from 'react'
import { Box, Text } from '../ink.js'
import type { CommandLive, LiveProgram } from '../utils/commandMetrics.js'
import { formatFileSize } from '../utils/format.js'
import { stateColor, stateText } from './CommandCost.js'

const MAX_PROGRAMS = 5
const MAX_NAME = 24

/** «tsc», «chromium ×9». */
export function programName({ name, count }: Pick<LiveProgram, 'name' | 'count'>): string {
  return count > 1 ? `${name} ×${count}` : name
}

/**
 * Los que explican qué pasa: primero quien trabaja y luego quien espera algo de fuera (red, disco, una pausa). Los que
 * solo esperan a otro programa del mismo comando se cuentan aparte, salvo que no haya más.
 */
export function pickPrograms(programs: LiveProgram[]): { shown: LiveProgram[]; hidden: number } {
  const telling = programs.filter(p => p.kind !== 'otro')
  const shown = [...(telling.length > 0 ? telling : programs)]
    .sort((a, b) => Number(b.kind === 'cpu') - Number(a.kind === 'cpu'))
    .slice(0, MAX_PROGRAMS)
  return { shown, hidden: programs.length - shown.length }
}

/** Los procesos de un comando en marcha dentro de su bloque: una línea por programa, con qué hace, CPU y memoria. */
export function LivePrograms({ live, elapsedMs }: { live: CommandLive; elapsedMs: number }): React.ReactNode {
  const { shown, hidden } = pickPrograms(live.programs)
  const nameWidth = Math.min(MAX_NAME, Math.max(0, ...shown.map(p => programName(p).length)))
  return (
    <Box flexDirection="column">
      {shown.map(p => (
        <Box key={p.name}>
          <Box width={nameWidth + 2} flexShrink={0}>
            <Text wrap="truncate-end">{programName(p)}</Text>
          </Box>
          <Box width={22} flexShrink={0}>
            <Text color={stateColor(p.kind, elapsedMs)}>{stateText(p.kind)}</Text>
          </Box>
          <Text dimColor wrap="truncate-end">
            {`CPU ${Math.round(p.cpuShare * 100)}%`.padEnd(10)}
            {formatFileSize(p.memBytes)}
          </Text>
        </Box>
      ))}
      {hidden > 0 && <Text dimColor>y {hidden} más</Text>}
    </Box>
  )
}

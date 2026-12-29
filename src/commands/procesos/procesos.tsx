import figures from 'figures'
import * as React from 'react'
import { formatMs, nowText, SLOW_MS, stateText } from '../../components/CommandCost.js'
import { Dialog } from '../../components/design-system/Dialog.js'
import { useTerminalSize } from '../../hooks/useTerminalSize.js'
import { useInterval } from '../../ink/hooks/use-interval.js'
import { Box, Text, useInput } from '../../ink.js'
import type { LocalJSXCommandCall } from '../../types/command.js'
import type { ProcSample, WaitKind } from '../../utils/commandMetrics.js'
import { formatFileSize } from '../../utils/format.js'
import { type LiveCommand, type LiveSnapshot, readLiveCommands } from '../../utils/liveCommands.js'

const REFRESH_MS = 1000
const MAX_ROWS = 12
const MAX_PROCS = 8
/** Por debajo de este ancho, CPU y memoria dejan sitio a lo que hace el comando. */
const WIDE_COLUMNS = 110

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** «3 comandos en marcha: 1 trabaja y 2 esperan». */
export function summaryText({ commands, sessions }: Pick<LiveSnapshot, 'commands' | 'sessions'>): string {
  if (commands.length === 0) {
    return `Ningún comando en marcha en ${plural(sessions, 'sesión abierta', 'sesiones abiertas')}. Se actualiza solo.`
  }
  const working = commands.filter(c => c.now.waitingOn === 'cpu').length
  const waiting = commands.length - working
  const parts = [
    working > 0 && plural(working, 'trabaja', 'trabajan'),
    waiting > 0 && plural(waiting, 'espera', 'esperan'),
  ]
  return `${plural(commands.length, 'comando', 'comandos')} en marcha: ${parts.filter(Boolean).join(' y ')}`
}

export type TreeLine = { pid: number; name: string; depth: number; kind?: WaitKind }

/** Los procesos de un comando, cada hijo debajo de su padre. Solo los que no tienen hijos dicen qué hacen. */
export function treeLines({ procs, now }: Pick<LiveCommand, 'procs' | 'now'>): TreeLine[] {
  const under = (parent: number, depth: number): TreeLine[] =>
    procs
      .filter(p => p.parent === parent)
      .sort((a, b) => a.pid - b.pid)
      .flatMap((p: ProcSample) => [
        {
          pid: p.pid,
          name: p.name,
          depth,
          kind: p.pid === now.pid ? now.waitingOn : p.leaf ? p.kind : undefined,
        },
        ...under(p.pid, depth + 1),
      ])
  return under(0, 0)
}

const stateColor = (kind: WaitKind | undefined, elapsedMs: number) =>
  kind === 'cpu' ? 'success' : elapsedMs >= SLOW_MS ? 'warning' : undefined

type CellsProps = {
  wide: boolean
  pointer?: string
  session: React.ReactNode
  elapsed: React.ReactNode
  cpu: React.ReactNode
  memory: React.ReactNode
  now: React.ReactNode
  what: React.ReactNode
}

function Cells({ wide, pointer = ' ', session, elapsed, cpu, memory, now, what }: CellsProps): React.ReactNode {
  return (
    <Box>
      <Box width={2} flexShrink={0}>
        <Text color="suggestion">{pointer}</Text>
      </Box>
      <Box width={24} flexShrink={0}>
        {session}
      </Box>
      <Box width={8} flexShrink={0}>
        {elapsed}
      </Box>
      {wide && (
        <Box width={7} flexShrink={0}>
          {cpu}
        </Box>
      )}
      {wide && (
        <Box width={9} flexShrink={0}>
          {memory}
        </Box>
      )}
      <Box width={32} flexShrink={0}>
        {now}
      </Box>
      <Box flexGrow={1} flexShrink={1}>
        {what}
      </Box>
    </Box>
  )
}

function CommandRow({ command: c, selected, wide }: { command: LiveCommand; selected: boolean; wide: boolean }) {
  return (
    <Cells
      wide={wide}
      pointer={selected ? figures.pointer : ' '}
      session={
        <Text bold={selected} wrap="truncate-end">
          {c.session}
        </Text>
      }
      elapsed={<Text>{formatMs(c.elapsedMs)}</Text>}
      cpu={<Text>{Math.round(c.cpuShare * 100)}%</Text>}
      memory={<Text>{formatFileSize(c.memBytes)}</Text>}
      now={
        <Text color={stateColor(c.now.waitingOn, c.elapsedMs)} wrap="truncate-end">
          {nowText(c.now)}
        </Text>
      }
      what={<Text wrap="truncate-end">{c.description || oneLine(c.command)}</Text>}
    />
  )
}

function CommandDetail({ command: c, columns }: { command: LiveCommand; columns: number }) {
  const lines = treeLines(c)
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text dimColor>{clip(oneLine(c.command), (columns - 6) * 3)}</Text>
      <Box flexDirection="column" marginTop={1}>
        {lines.slice(0, MAX_PROCS).map(line => (
          <Text key={line.pid}>
            {'  '.repeat(line.depth)}
            {line.name}
            {line.kind && <Text color={stateColor(line.kind, c.elapsedMs)}> {stateText(line.kind)}</Text>}
          </Text>
        ))}
        {lines.length > MAX_PROCS && <Text dimColor>y {lines.length - MAX_PROCS} procesos más</Text>}
      </Box>
    </Box>
  )
}

function ProcessesPanel({ onExit }: { onExit: () => void }): React.ReactNode {
  const { columns } = useTerminalSize()
  const [snapshot, setSnapshot] = React.useState<LiveSnapshot | null>(null)
  const [selectedPid, setSelectedPid] = React.useState<number | null>(null)
  const latest = React.useRef<LiveSnapshot | undefined>(undefined)
  const reading = React.useRef(false)

  const refresh = async () => {
    if (reading.current) return
    reading.current = true
    try {
      latest.current = await readLiveCommands(latest.current)
      setSnapshot(latest.current)
    } finally {
      reading.current = false
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo la primera foto; las demás, el intervalo
  React.useEffect(() => void refresh(), [])
  useInterval(() => void refresh(), REFRESH_MS)

  const commands = snapshot?.commands ?? []
  const index = Math.max(0, commands.findIndex(c => c.pid === selectedPid))
  const selected = commands[index]
  const wide = columns >= WIDE_COLUMNS
  const first = Math.max(0, index - MAX_ROWS + 1)
  const hidden = commands.length - Math.min(MAX_ROWS, commands.length)

  useInput((_input, key) => {
    if (key.upArrow) setSelectedPid(commands[Math.max(0, index - 1)]?.pid ?? null)
    if (key.downArrow) setSelectedPid(commands[Math.min(commands.length - 1, index + 1)]?.pid ?? null)
  })

  return (
    <Dialog
      title="Procesos en marcha"
      subtitle={snapshot ? summaryText(snapshot) : 'Leyendo…'}
      onCancel={onExit}
      inputGuide={exit =>
        exit.pending ? <Text>Pulsa {exit.keyName} otra vez para salir</Text> : <Text>↑↓ elige un comando · Esc sale</Text>
      }
    >
      {selected && (
        <Box flexDirection="column">
          <Cells
            wide={wide}
            session={<Text dimColor>sesión</Text>}
            elapsed={<Text dimColor>lleva</Text>}
            cpu={<Text dimColor>CPU</Text>}
            memory={<Text dimColor>memoria</Text>}
            now={<Text dimColor>ahora</Text>}
            what={<Text dimColor>qué hace</Text>}
          />
          {commands.slice(first, first + MAX_ROWS).map(c => (
            <Box key={c.pid}>
              <CommandRow command={c} selected={c === selected} wide={wide} />
            </Box>
          ))}
          {hidden > 0 && <Text dimColor> y {hidden} más</Text>}
          <CommandDetail command={selected} columns={columns} />
        </Box>
      )}
    </Dialog>
  )
}

export const call: LocalJSXCommandCall = async onDone => (
  <ProcessesPanel onExit={() => onDone(undefined, { display: 'skip' })} />
)

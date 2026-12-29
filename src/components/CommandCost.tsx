import * as React from 'react';
import { Box, Text } from '../ink.js';
import type { NormalizedMessage } from '../types/message.js';
import type { CommandMetrics, CommandNow, WaitKind } from '../utils/commandMetrics.js';
import { formatFileSize } from '../utils/format.js';

/** Desde aquí se resalta: el mismo umbral que el tiempo entre horas del historial. */
export const SLOW_MS = 30_000;
/** Por debajo no se explica la espera: hay pocas muestras y no importa. */
const EXPLAIN_MS = 2000;
const WAIT_LABEL: Record<Exclude<WaitKind, 'cpu' | 'otro'>, string> = {
  red: 'esperando red',
  disco: 'esperando disco',
  candado: 'esperando un candado',
  pausa: 'en pausa',
  teclado: 'esperando teclado'
};

/** Qué hace un proceso ahora: «trabajando», «esperando red», «en pausa». */
export function stateText(kind: WaitKind): string {
  return kind === 'cpu' ? 'trabajando' : kind === 'otro' ? 'esperando' : WAIT_LABEL[kind];
}

/** Verde si trabaja; de aviso si el comando lleva rato y está esperando. */
export function stateColor(kind: WaitKind | undefined, elapsedMs: number): 'success' | 'warning' | undefined {
  return kind === 'cpu' ? 'success' : elapsedMs >= SLOW_MS ? 'warning' : undefined;
}

/** Lo que hace un comando entero, con el proceso que lo explica: «trabajando (tsc)», «esperando red (adb)». */
export function nowText({ waitingOn, waitingProc }: CommandNow): string {
  return `${stateText(waitingOn)} (${waitingProc})`;
}

export function formatMs(ms: number): string {
  if (ms < 100) return `${Math.round(ms)}ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m${two(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h${two(Math.floor(seconds % 3600 / 60))}m`;
}

const cpuMs = (m: CommandMetrics) => m.cpuUserMs === undefined ? undefined : m.cpuUserMs + (m.cpuSysMs ?? 0);

/** Lo que explica un comando lento que apenas usa CPU. */
function waitText(m: CommandMetrics): string | null {
  if (m.execMs < EXPLAIN_MS || !m.waitingOn || m.waitingOn === 'cpu' || m.waitingOn === 'otro') return null;
  const cpu = cpuMs(m);
  if (cpu !== undefined && cpu >= m.execMs / 2) return null;
  return `${WAIT_LABEL[m.waitingOn]}${m.waitingProc ? ` (${m.waitingProc})` : ''}`;
}

/** «8.2s · CPU 0.3s (4%) · 340MB · disco 20MB · esperando red (curl) · hooks 1.1s»: solo sale lo que pesa. */
export function commandCostText(m: CommandMetrics): string {
  const cpu = cpuMs(m);
  const disk = (m.diskReadBytes ?? 0) + (m.diskWriteBytes ?? 0);
  return [
    formatMs(m.execMs),
    cpu !== undefined && `CPU ${formatMs(cpu)}${m.execMs >= 1000 ? ` (${Math.round(cpu / m.execMs * 100)}%)` : ''}`,
    m.memBytes && formatFileSize(m.memBytes),
    disk >= 1024 * 1024 && `disco ${formatFileSize(disk)}`,
    waitText(m),
    m.queueMs >= 1000 && `en cola ${formatMs(m.queueMs)}`,
    m.permissionMs >= 1000 && `permiso ${formatMs(m.permissionMs)}`,
    m.preHooksMs + m.afterMs >= 500 && `hooks ${formatMs(m.preHooksMs + m.afterMs)}`
  ].filter(Boolean).join(' · ');
}

/** Suma de los comandos de un grupo plegado, y por qué tardó el más lento. */
export function groupCostText(list: CommandMetrics[]): string {
  if (list.length === 1) return commandCostText(list[0]!);
  const sum = (pick: (m: CommandMetrics) => number) => list.reduce((total, m) => total + pick(m), 0);
  const slowest = list.reduce((a, b) => b.execMs > a.execMs ? b : a);
  return [
    `${list.length} comandos: ${formatMs(sum(m => m.execMs))}`,
    `CPU ${formatMs(sum(m => cpuMs(m) ?? 0))}`,
    [`el más lento ${formatMs(slowest.execMs)}`, waitText(slowest)].filter(Boolean).join(', ')
  ].join(' · ');
}

export function commandMetricsOf(msg: NormalizedMessage | undefined): CommandMetrics | undefined {
  return msg?.type === 'user' ? msg.commandMetrics as CommandMetrics | undefined : undefined;
}

/** Línea con lo que ha costado un comando, debajo de su salida. */
export function CommandCost({
  metrics
}: {
  metrics: CommandMetrics[];
}): React.ReactNode {
  if (metrics.length === 0) return null;
  const isSlow = metrics.some(m => m.execMs >= SLOW_MS);
  return <Box flexDirection="row">
      <Box width={5} flexShrink={0}>
        <Text dimColor>{'  ⎿  '}</Text>
      </Box>
      <Text dimColor={!isSlow} color={isSlow ? 'warning' : undefined}>{groupCostText(metrics)}</Text>
    </Box>;
}

import * as React from 'react';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { Box, NoSelect, Text } from '../ink.js';
import { TIME_GUTTER_WIDTH, type TimeDelta } from './messageTime.js';

type Props = {
  time: string | null;
  /** Tiempo desde la hora anterior: va en la línea en blanco que separa las dos. */
  delta?: TimeDelta | null;
  /** Ancho del contenido, sin la columna de la hora. */
  contentWidth: number;
  /** Líneas que hay encima de la primera línea del mensaje. */
  top?: number;
  children: React.ReactNode;
};

const InTimeGutterContext = React.createContext(false);

/**
 * Pinta la hora a la izquierda de un mensaje, a la altura de su primera línea, y en la línea en blanco que
 * esos mensajes dejan encima, el tiempo pasado desde la hora anterior. El margen inferior negativo hace que no ocupen altura y
 * `overflow` la recorta: un mensaje que no pinta nada sigue sin dejar rastro.
 */
export function TimeGutter({
  time,
  delta,
  contentWidth,
  top = 1,
  children
}: Props): React.ReactNode {
  return <Box flexDirection="row" alignItems="flex-start" overflow={time ? 'hidden' : undefined}>
      <NoSelect fromLeftEdge width={TIME_GUTTER_WIDTH} flexShrink={0} flexDirection="column" height={top + 1} marginBottom={-(top + 1)}>
        <Box height={top} width={TIME_GUTTER_WIDTH - 1} justifyContent="flex-end">
          {time && delta && <Text dimColor={!delta.slow} color={delta.slow ? 'warning' : undefined}>{delta.text}</Text>}
        </Box>
        {time && <Text dimColor>{time}</Text>}
      </NoSelect>
      <Box flexDirection="column" width={contentWidth} flexShrink={0}>
        <InTimeGutterContext.Provider value={true}>{children}</InTimeGutterContext.Provider>
      </Box>
    </Box>;
}

/**
 * Hora propia para un elemento de dentro de un mensaje (cada herramienta de un grupo desplegado): sale a
 * la misma columna que la del mensaje. Sin columna de hora alrededor (terminal estrecha) no cambia nada.
 */
export function NestedTimeGutter({
  time,
  delta,
  children
}: Omit<Props, 'contentWidth' | 'top'>): React.ReactNode {
  const {
    columns
  } = useTerminalSize();
  if (!React.useContext(InTimeGutterContext)) return children;
  return <Box marginLeft={-TIME_GUTTER_WIDTH}>
      <TimeGutter time={time} delta={delta} contentWidth={columns}>{children}</TimeGutter>
    </Box>;
}

/** Tiempo total del turno, en su propia línea debajo de la respuesta final. */
export function TurnTotal({
  total
}: {
  total: string;
}): React.ReactNode {
  return <NoSelect fromLeftEdge flexDirection="row">
      <Box width={TIME_GUTTER_WIDTH - 1} flexShrink={0} justifyContent="flex-end">
        <Text bold>{total}</Text>
      </Box>
      <Text dimColor> en total, desde tu mensaje</Text>
    </NoSelect>;
}

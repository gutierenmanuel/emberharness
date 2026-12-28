import * as React from 'react';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { Box, NoSelect, Text } from '../ink.js';
import { TIME_GUTTER_WIDTH } from './messageTime.js';

type Props = {
  time: string | null;
  /** Ancho del contenido, sin la columna de la hora. */
  contentWidth: number;
  /** Líneas que hay encima de la primera línea del mensaje. */
  top?: number;
  children: React.ReactNode;
};

const InTimeGutterContext = React.createContext(false);

/**
 * Pinta la hora a la izquierda de un mensaje, a la altura de su primera línea (los mensajes con hora
 * dejan una línea en blanco encima). El margen inferior negativo hace que la hora no ocupe altura y
 * `overflow` la recorta: un mensaje que no pinta nada sigue sin dejar rastro.
 */
export function TimeGutter({
  time,
  contentWidth,
  top = 1,
  children
}: Props): React.ReactNode {
  return <Box flexDirection="row" alignItems="flex-start" overflow={time ? 'hidden' : undefined}>
      <NoSelect fromLeftEdge width={TIME_GUTTER_WIDTH} flexShrink={0} height={1} marginTop={top} marginBottom={-(top + 1)}>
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
  children
}: Omit<Props, 'contentWidth' | 'top'>): React.ReactNode {
  const {
    columns
  } = useTerminalSize();
  if (!React.useContext(InTimeGutterContext)) return children;
  return <Box marginLeft={-TIME_GUTTER_WIDTH}>
      <TimeGutter time={time} contentWidth={columns}>{children}</TimeGutter>
    </Box>;
}

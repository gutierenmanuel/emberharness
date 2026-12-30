import * as React from 'react'
import { Dialog } from '../../components/design-system/Dialog.js'
import { Box, Text } from '../../ink.js'
import { addChatgptAccount } from './actions.js'

/** `/account add chatgpt`: waits while the person signs in with the browser. */
export function ChatgptLogin({ onDone }: { onDone: (message: string) => void }): React.ReactNode {
  // Only set when the browser could not be opened.
  const [manualUrl, setManualUrl] = React.useState<string | null>(null)

  React.useEffect(() => {
    const abort = new AbortController()
    addChatgptAccount(setManualUrl, abort.signal).then(
      result => onDone(result.message),
      err => {
        if (!abort.signal.aborted) onDone(err instanceof Error ? err.message : String(err))
      },
    )
    return () => abort.abort()
  }, [])

  return (
    <Dialog
      title="Continuar con ChatGPT"
      subtitle="Entra en el navegador y acepta el uso de tu plan; Esc cancela"
      onCancel={() => onDone('Inicio de sesión cancelado.')}
      color="permission"
    >
      <Box flexDirection="column" gap={1}>
        <Text>Las peticiones de emberh contarán en el límite de tu plan, no en la API de pago.</Text>
        {manualUrl ? <Text>No se pudo abrir el navegador. Abre esta página: {manualUrl}</Text> : <Text dimColor>Esperando al navegador…</Text>}
      </Box>
    </Dialog>
  )
}

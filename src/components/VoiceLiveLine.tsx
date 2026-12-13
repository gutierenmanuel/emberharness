import * as React from 'react'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { Box, Text } from '../ink.js'
import { useCommandQueue } from '../hooks/useCommandQueue.js'
import {
  getVoiceLive,
  subscribeVoiceLive,
  voiceLiveExpire,
  voiceLiveNextExpiry,
  voiceLineView,
} from '../utils/voiceLiveState.js'
import { isVoiceOrigin } from '../utils/voiceOrigin.js'

/**
 * One line right above the prompt input with the state of the voice, while
 * listening is on: listening / dictating / sent / queued (a voice message
 * waiting for the running tool to finish) / kept (the person typed over the
 * voice text, it stays in the prompt as theirs). The live text itself goes
 * INSIDE the prompt when it was empty (voiceInputBridge.ts); this line only
 * shows it (confirmed normal, provisional dim) when the person was typing, so
 * their text is never overwritten. In push-to-talk mode it says how to talk (`ptt: F9 o toque en el Omi`) and
 * shows `dictando…` while a take is open. Nothing is rendered when listening is off.
 */
function VoiceLiveLineImpl(): React.ReactNode {
  const live = useSyncExternalStore(subscribeVoiceLive, getVoiceLive)
  const queue = useCommandQueue()
  const queuedVoice = useMemo(() => queue.filter(c => isVoiceOrigin(c.origin)).length, [queue])

  // Decay (stale dictation, "sent" confirmation) is time-based: schedule the next one.
  useEffect(() => {
    const ms = voiceLiveNextExpiry()
    if (ms === null) return
    const t = setTimeout(() => voiceLiveExpire(), ms + 5)
    return () => clearTimeout(t)
  }, [live])

  const v = voiceLineView(live, queuedVoice)
  if (v.kind === 'off') return null
  return (
    <Box paddingX={2} flexShrink={0}>
      {v.kind === 'ptt-take' ? (
        <Text>
          <Text color="cyan">🎙 dictando…</Text>
          <Text dimColor> · se envía al terminar{v.waiting > 0 ? ` (+${v.waiting} en cola)` : ''}</Text>
        </Text>
      ) : v.kind === 'ptt-idle' ? (
        <Text dimColor>🎙 ptt: F9 o toque en el Omi</Text>
      ) : v.kind === 'dictating' ? (
        <Text wrap="truncate-start">
          <Text color="cyan">🎙 dictando… </Text>
          <Text>{v.text}</Text>
          {v.provisional ? <Text dimColor>{v.text ? ' ' : ''}{v.provisional}</Text> : null}
          {v.waiting > 0 ? <Text dimColor> (+{v.waiting} en cola)</Text> : null}
        </Text>
      ) : v.kind === 'in-prompt' ? (
        <Text>
          <Text color="cyan">🎙 dictando en el prompt</Text>
          <Text dimColor> · se envía al hacer pausa{v.waiting > 0 ? ` (+${v.waiting} en cola)` : ''}</Text>
        </Text>
      ) : v.kind === 'kept' ? (
        <Text color="yellow">🎙 escribiste encima: la frase se queda en tu prompt y la envías tú</Text>
      ) : v.kind === 'queued' ? (
        <Text color="yellow">
          🎙 en cola ({v.waiting}): se envía al acabar la herramienta en curso
        </Text>
      ) : v.kind === 'sent' ? (
        <Text color="green">🎙 enviado ✓</Text>
      ) : (
        <Text dimColor>🎙 escuchando</Text>
      )}
    </Box>
  )
}

export const VoiceLiveLine = React.memo(VoiceLiveLineImpl)

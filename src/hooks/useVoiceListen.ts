import { useEffect } from 'react'
import { installVoiceSpeak } from '../utils/voiceSpeakRuntime.js'
import {
  startVoiceListenAtBoot,
  stopVoiceListen,
  voiceListenEnabled,
} from '../utils/voiceListenRuntime.js'

/**
 * Native listening mode (step 2): while the REPL is mounted and
 * FNHARNESS_VOICE_LISTEN=1, the voice child feeds the command queue with
 * origin `voice`. A no-op without the variable. If another session holds the
 * voice lock, this one keeps retrying for a while (FNHARNESS_VOICE_LOCK_WAIT_MS,
 * two minutes by default): a resumed session starts before the old one exits.
 */
export function useVoiceListen(): void {
  useEffect(() => {
    if (!voiceListenEnabled()) return
    const uninstallSpeak = installVoiceSpeak() // barge-in: speech_start cancels the spoken output
    const cancelRetry = startVoiceListenAtBoot()
    return () => {
      cancelRetry()
      uninstallSpeak()
      stopVoiceListen()
    }
  }, [])
}

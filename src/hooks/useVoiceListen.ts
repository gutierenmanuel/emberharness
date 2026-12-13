import { useEffect } from 'react'
import { installVoiceSpeak } from '../utils/voiceSpeakRuntime.js'
import { startVoiceListen, stopVoiceListen, voiceListenEnvMode } from '../utils/voiceListenRuntime.js'

/**
 * Native listening mode (step 2): while the REPL is mounted and
 * FNHARNESS_VOICE_LISTEN=1|on, the voice child feeds the command queue with
 * origin `voice`; with FNHARNESS_VOICE_LISTEN=ptt (push to talk) there is no child: the
 * dictation of chati (F9 / Omi touch) is the voice. A no-op without the variable. If another session already
 * holds the voice lock, this one simply does not listen.
 */
export function useVoiceListen(): void {
  useEffect(() => {
    const mode = voiceListenEnvMode()
    if (!mode) return
    const uninstallSpeak = installVoiceSpeak() // barge-in: speech_start cancels the spoken output
    startVoiceListen({ mode })
    return () => {
      uninstallSpeak()
      stopVoiceListen()
    }
  }, [])
}

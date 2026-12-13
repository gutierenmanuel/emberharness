import { useEffect } from 'react'
import { installVoiceSpeak } from '../utils/voiceSpeakRuntime.js'
import { startVoiceListenAtBoot, stopVoiceListen, voiceListenEnvMode } from '../utils/voiceListenRuntime.js'

/**
 * Native listening mode (step 2): while the REPL is mounted and
 * FNHARNESS_VOICE_LISTEN=1|on, the voice child feeds the command queue with
 * origin `voice`; with FNHARNESS_VOICE_LISTEN=ptt (push to talk) there is no child:
 * the dictation of chati (F9 / Omi touch) is the voice. A no-op without the variable.
 * If another session holds the voice lock, this one keeps retrying for a while
 * (FNHARNESS_VOICE_LOCK_WAIT_MS, two minutes by default): a resumed session starts
 * before the old one exits.
 */
export function useVoiceListen(): void {
  useEffect(() => {
    const mode = voiceListenEnvMode()
    if (!mode) return
    const uninstallSpeak = installVoiceSpeak() // barge-in: speech_start cancels the spoken output
    const cancelRetry = startVoiceListenAtBoot({ mode })
    return () => {
      cancelRetry()
      uninstallSpeak()
      stopVoiceListen()
    }
  }, [])
}

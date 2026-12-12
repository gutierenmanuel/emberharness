/**
 * Native listening mode: draws the live voice text INSIDE the prompt input,
 * the confirmed words in the normal colour and the provisional tail dim, the
 * way transcriptor_vivo draws its "en curso" line.
 *
 * It reuses the external dictation controller (externalDictation.ts, the same
 * one chati's F9 dictation drives over the UDS socket): `begin` remembers the
 * text around the cursor, every `update` rewrites the voice block with
 * `committed` + `interim` (dim range), and `cancel` removes it again. The
 * bridge follows voiceLiveState.ts: while a phrase is being dictated it mirrors
 * it into the prompt; when the phrase is sent, discarded or expires it takes the
 * voice text out (the phrase goes to the queue as a voice message, as before).
 *
 * Never overwrite the person's typing:
 *  - if the prompt is NOT empty when a phrase starts (they were typing), or an
 *    F9 dictation is active, the voice text goes to the line above the input
 *    (VoiceLiveLine) and the prompt is left alone (`where: 'line'`);
 *  - if they type (or submit) while the voice text is in the prompt, the
 *    controller ends the dictation leaving the text as it is: from then on that
 *    text is theirs (`where: 'taken'`) and the phrase is NOT sent by itself
 *    (voiceListenRuntime asks `takenOver()` before enqueueing), so nothing is
 *    sent twice.
 */

import { externalDictation, type DictationController } from './externalDictation.js'
import { getVoiceLive, subscribeVoiceLive, voiceLiveWhere, type VoiceLive } from './voiceLiveState.js'

export type VoiceInputController = Pick<DictationController, 'handle' | 'activeId' | 'hostInput'>

type Mode = 'none' | 'input' | 'line' | 'taken'

export type VoiceInputBridge = {
  /** Mirror the current live state (called on every change while attached). */
  sync: (live: VoiceLive) => void
  /** The person typed over the voice text: the current phrase must not be sent by itself. */
  takenOver: () => boolean
  /** Subscribe to voiceLiveState; returns the unsubscribe (which also takes the voice text out). */
  attach: () => () => void
  mode: () => Mode
}

export function createVoiceInputBridge(ctl: VoiceInputController = externalDictation): VoiceInputBridge {
  let mode: Mode = 'none'
  let id = ''
  let seq = 0

  const lostOurs = () => mode === 'input' && ctl.activeId() !== id

  function release(): void {
    if (mode === 'input' && ctl.activeId() === id) ctl.handle({ type: 'dictation', op: 'cancel', id })
    mode = 'none'
    id = ''
  }

  let inSync = false

  function sync(live: VoiceLive): void {
    if (inSync) return // voiceLiveWhere below emits a change: do not mirror twice
    inSync = true
    try {
      syncNow(live)
    } finally {
      inSync = false
    }
  }

  function syncNow(live: VoiceLive): void {
    if (live.phase !== 'dictating') {
      release()
      return
    }
    if (!live.text && !live.provisional) return
    if (mode === 'none') {
      if (ctl.hostInput() === '' && ctl.activeId() === null) {
        seq += 1
        id = `escucha-${process.pid}-${seq}`
        mode = ctl.handle({ type: 'dictation', op: 'begin', id }).ok ? 'input' : 'line'
      } else {
        mode = 'line'
      }
    }
    if (mode === 'input') {
      if (lostOurs()) {
        mode = 'taken'
      } else {
        const r = ctl.handle({ type: 'dictation', op: 'update', id, committed: live.text, interim: live.provisional })
        if (!r.ok) mode = r.error === 'user-edit' ? 'taken' : 'line'
      }
    }
    voiceLiveWhere(mode === 'none' ? null : mode)
  }

  return {
    sync,
    takenOver: () => mode === 'taken' || lostOurs(),
    attach() {
      const unsub = subscribeVoiceLive(() => sync(getVoiceLive()))
      return () => {
        unsub()
        release()
      }
    },
    mode: () => mode,
  }
}

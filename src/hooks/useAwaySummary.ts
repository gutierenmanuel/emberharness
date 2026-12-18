import { feature } from 'bun:bundle'
import { useEffect, useRef } from 'react'
import {
  getTerminalFocusState,
  subscribeTerminalFocus,
} from '../ink/terminal-focus-state.js'
import { generateAwaySummary } from '../services/awaySummary.js'
import { useAppState } from '../state/AppState.js'
import type { Message } from '../types/message.js'
import { createAwaySummaryMessage } from '../utils/messages.js'
import {
  hasRecapSinceLastUserPrompt,
  isRecapEnabled,
  recapIdleMs,
  turnWarrantsRecap,
} from '../utils/recap.js'

const BLUR_DELAY_MS = 5 * 60_000

type SetMessages = (updater: (prev: Message[]) => Message[]) => void

/**
 * Appends the "※ recap" system message (subtype `away_summary`; `useLogMessages`
 * persists it in the transcript JSONL). Two triggers, one recap per user turn:
 *
 *  1. Terminal blurred for 5 minutes (original Claude Code trigger). Focus state
 *     'unknown' (no DECSET 1004 support) never fires it.
 *  2. End of conversation: a turn with real work (see `turnWarrantsRecap`) ended
 *     and the session stayed idle for `recapIdleMs()` (30 s, FNHARNESS_RECAP_IDLE_SECONDS).
 *     Works in terminals without focus reporting.
 *
 * Both skip while a turn is running and when a recap already exists since the
 * last real user prompt. Enabled by default; `recapEnabled: false` in
 * settings.json or FNHARNESS_RECAP=0 turns it off.
 */
export function useAwaySummary(
  messages: readonly Message[],
  setMessages: SetMessages,
  isLoading: boolean,
): void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const messagesRef = useRef(messages)
  const isLoadingRef = useRef(isLoading)
  const pendingRef = useRef(false)
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const generateRef = useRef<(() => Promise<void>) | null>(null)

  messagesRef.current = messages
  isLoadingRef.current = isLoading

  const enabled = isRecapEnabled(useAppState(s => s.settings.recapEnabled))
  const wasLoadingRef = useRef(isLoading)

  useEffect(() => {
    if (!feature('AWAY_SUMMARY')) return
    if (!enabled) return

    function clearTimer(): void {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }

    function abortInFlight(): void {
      abortRef.current?.abort()
      abortRef.current = null
    }

    async function generate(): Promise<void> {
      pendingRef.current = false
      if (hasRecapSinceLastUserPrompt(messagesRef.current)) return
      abortInFlight()
      const controller = new AbortController()
      abortRef.current = controller
      const text = await generateAwaySummary(
        messagesRef.current,
        controller.signal,
      )
      if (controller.signal.aborted || text === null) return
      setMessages(prev => [...prev, createAwaySummaryMessage(text)])
    }

    function onBlurTimerFire(): void {
      timerRef.current = null
      if (isLoadingRef.current) {
        pendingRef.current = true
        return
      }
      void generate()
    }

    function onFocusChange(): void {
      const state = getTerminalFocusState()
      if (state === 'blurred') {
        clearTimer()
        timerRef.current = setTimeout(onBlurTimerFire, BLUR_DELAY_MS)
      } else if (state === 'focused') {
        clearTimer()
        abortInFlight()
        pendingRef.current = false
      }
      // 'unknown' → no-op
    }

    const unsubscribe = subscribeTerminalFocus(onFocusChange)
    // Handle the case where we're already blurred when the effect mounts
    onFocusChange()
    generateRef.current = generate

    return () => {
      unsubscribe()
      clearTimer()
      abortInFlight()
      generateRef.current = null
    }
  }, [enabled, setMessages])

  // Timer fired mid-turn → fire when turn ends (if still blurred).
  // A new turn starting cancels the end-of-conversation timer and any
  // in-flight generation; a turn with real work ending arms it.
  useEffect(() => {
    if (!feature('AWAY_SUMMARY')) return
    if (!enabled) return
    const wasLoading = wasLoadingRef.current
    wasLoadingRef.current = isLoading

    if (isLoading) {
      if (idleTimerRef.current !== null) {
        clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
      abortRef.current?.abort()
      abortRef.current = null
      return
    }

    if (pendingRef.current && getTerminalFocusState() === 'blurred') {
      void generateRef.current?.()
      return
    }

    // Only a turn that ended while this hook was mounted (not a resumed log).
    if (!wasLoading) return
    if (!turnWarrantsRecap(messagesRef.current)) return
    idleTimerRef.current = setTimeout(() => {
      idleTimerRef.current = null
      if (isLoadingRef.current) return
      if (!turnWarrantsRecap(messagesRef.current)) return
      void generateRef.current?.()
    }, recapIdleMs())
    return () => {
      if (idleTimerRef.current !== null) {
        clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
    }
  }, [isLoading, enabled])
}

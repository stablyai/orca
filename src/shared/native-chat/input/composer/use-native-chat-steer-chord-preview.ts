import type * as React from 'react'
import type { NativeChatFollowUpBehavior } from './native-chat-follow-up-behavior'

/** What Cmd/Ctrl+Enter would do now: the typed draft the other way, or the head queued card in. */
export type NativeChatSteerChordPreview = NativeChatFollowUpBehavior | 'steer-queued'

/** Hold lifetime shared by the preview and both Enter handlers: one hold queues at most one draft. */
export type NativeChatSteerChordHold = {
  spent: () => boolean
  spend: () => void
}

export type NativeChatSteerChordPreviewResult = {
  preview: NativeChatSteerChordPreview | null
  runPreview: () => void
  hold: NativeChatSteerChordHold
}

// Long enough that Cmd+C, Cmd+V and other quick chords never flash the button.
export const NATIVE_CHAT_STEER_CHORD_HOLD_MS = 150

const PROMPT_EDITOR_ATTR = 'data-native-chat-prompt-editor'
const COMPOSITION_RESET_ATTR = 'data-native-chat-composition-reset'

function isPromptEditor(target: EventTarget | null): target is Element {
  return target instanceof Element && target.hasAttribute(PROMPT_EDITOR_ATTR)
}

/** Built with the caller's own React: desktop and the phone bundle each resolve a different copy. */
export function createNativeChatSteerChordPreviewHook({
  useEffect,
  useRef,
  useState
}: Pick<typeof React, 'useEffect' | 'useRef' | 'useState'>) {
  return useNativeChatSteerChordPreview

  /** While the chord's modifier is held alone in this composer's text box, Send shows what Cmd/Ctrl+Enter would do. */
  function useNativeChatSteerChordPreview(
    /** A stable composer DOM element; anything else (a native view) previews nothing. */
    root: React.RefObject<unknown>,
    /** The send's own resolver: `alternateSend` is undefined where the chord sends no differently. */
    {
      alternateSend,
      hasDraft,
      chordSteersHead
    }: {
      alternateSend?: NativeChatFollowUpBehavior
      hasDraft: boolean
      /** On an empty composer the chord sends the head card now (the keydown's own flag). */
      chordSteersHead: boolean
    },
    /** Present only while there is a head card to steer. */
    steerHead: (() => unknown) | undefined,
    sendAlternate: () => void,
    /** An open picker takes Enter, so the chord previews nothing then. */
    pickerOpen: boolean,
    /** The chord's own modifier: Meta where Cmd+Enter sends, Control where Ctrl+Enter does. */
    chordKey: 'Meta' | 'Control',
    /** True when the alternate chord also requires Shift (while Mod+Enter is the primary send). */
    chordShift = false
  ): NativeChatSteerChordPreviewResult {
    // 'down' while the modifier is pressed alone and the delay runs; 'held' once it has passed.
    const [chord, setChord] = useState<'up' | 'down' | 'held'>('up')
    const phaseRef = useRef<'up' | 'down' | 'held'>('up')
    const spentRef = useRef(false)
    const [{ hold, release }] = useState(() => {
      const release = (): void => {
        if (phaseRef.current !== 'up') {
          phaseRef.current = 'up'
          setChord('up')
        }
      }
      // A spent hold previews nothing until the modifier is pressed again.
      const hold: NativeChatSteerChordHold = {
        spent: () => spentRef.current,
        spend: () => {
          spentRef.current = true
          release()
        }
      }
      return { hold, release }
    })
    const held = chord === 'held'
    const steersHead = (chordSteersHead || chordShift) && steerHead !== undefined
    const enabled = alternateSend !== undefined || steersHead
    const enabledRef = useRef(enabled)
    useEffect(() => {
      enabledRef.current = enabled
      if (!enabled) {
        release()
      }
    }, [enabled, release])
    useEffect(() => {
      const element = root.current
      if (!(element instanceof HTMLElement)) {
        return
      }
      const mac = chordKey === 'Meta'
      const resetHold = (): void => {
        spentRef.current = false
        release()
      }
      const onKeyDown = (event: KeyboardEvent): void => {
        // Any other key means a chord is under way (Enter included): it runs, the preview goes, hold stays.
        if (event.key !== chordKey && (!chordShift || event.key !== 'Shift')) {
          release()
          return
        }
        // Only the text box runs Cmd/Ctrl+Enter; events from toolbar controls never arm a preview.
        if (!isPromptEditor(event.target)) {
          release()
          return
        }
        const primaryDown = (mac ? event.metaKey : event.ctrlKey) || event.key === chordKey
        const shiftDown = event.shiftKey || event.key === 'Shift'
        // During IME composition the IME owns Enter; unexpected modifiers make it another chord.
        const otherModifier =
          event.altKey || (mac ? event.ctrlKey : event.metaKey) || (!chordShift && shiftDown)
        if (event.isComposing || otherModifier || !primaryDown || (chordShift && !shiftDown)) {
          release()
        } else if (!event.repeat) {
          spentRef.current = false
          if (enabledRef.current && phaseRef.current === 'up') {
            phaseRef.current = 'down'
            setChord('down')
          }
        }
      }
      const onKeyUp = (event: KeyboardEvent): void => {
        if (
          (event.key === chordKey || (chordShift && event.key === 'Shift')) &&
          isPromptEditor(event.target)
        ) {
          resetHold()
        }
      }
      const onFocusOut = (event: FocusEvent): void => {
        const { target } = event
        if (isPromptEditor(target)) {
          if (target.hasAttribute(COMPOSITION_RESET_ATTR)) {
            return
          }
          spentRef.current = false
        }
        release()
      }
      // macOS drops the Cmd key-up after Cmd+Tab, so leaving the window or tab ends the hold too.
      const onHidden = (): void => {
        if (document.hidden) {
          resetHold()
        }
      }
      element.addEventListener('keydown', onKeyDown)
      element.addEventListener('keyup', onKeyUp)
      element.addEventListener('focusout', onFocusOut)
      element.addEventListener('compositionstart', release)
      window.addEventListener('blur', resetHold)
      document.addEventListener('visibilitychange', onHidden)
      return () => {
        element.removeEventListener('keydown', onKeyDown)
        element.removeEventListener('keyup', onKeyUp)
        element.removeEventListener('focusout', onFocusOut)
        element.removeEventListener('compositionstart', release)
        window.removeEventListener('blur', resetHold)
        document.removeEventListener('visibilitychange', onHidden)
        resetHold()
      }
    }, [root, chordKey, chordShift, release])

    useEffect(() => {
      if (chord !== 'down') {
        return
      }
      const timer = setTimeout(() => {
        // Cmd+Tab inside the delay leaves the window before the preview would show.
        const next = document.hasFocus() ? 'held' : 'up'
        phaseRef.current = next
        setChord(next)
      }, NATIVE_CHAT_STEER_CHORD_HOLD_MS)
      return () => clearTimeout(timer)
    }, [chord])

    const preview: NativeChatSteerChordPreview | null =
      !held || pickerOpen
        ? null
        : hasDraft
          ? (alternateSend ?? (chordShift && steersHead ? 'steer-queued' : null))
          : steersHead
            ? 'steer-queued'
            : null

    const runPreview = (): void => {
      if (preview === 'steer-queued') {
        steerHead?.()
      } else if (preview) {
        // Clicking Queue spends the hold, so Enter on the emptied draft must not steer what was just queued.
        if (preview === 'queue') {
          hold.spend()
        }
        sendAlternate()
      }
    }
    return { preview, runPreview, hold }
  }
}

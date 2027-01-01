import type {
  AgentSessionPromptSuggestion,
  AgentSessionSuggestionFeedback
} from '../../agent-session-wire'

type Surface = { ready: boolean; visible?: string }
type Listener = (accepted?: string) => void
const surfaces = new Map<string, Set<Surface>>()
const listeners = new Map<string, Set<Listener>>()

// Let the old and new effects settle before counting a composer as gone.
function refresh(key: string) {
  queueMicrotask(() => listeners.get(key)?.forEach((listener) => listener()))
}

export function watchSuggestionSurface(
  scope: string | null | undefined,
  ready: boolean,
  visible?: string
): (() => void) | undefined {
  if (!scope) {
    return
  }
  const group = surfaces.get(scope) ?? new Set<Surface>()
  surfaces.set(scope, group)
  const surface = { ready, visible }
  group.add(surface)
  refresh(scope)
  return () => {
    group.delete(surface)
    if (!group.size) {
      surfaces.delete(scope)
    }
    refresh(scope)
  }
}

export function acceptedSuggestion(scope: string | null | undefined, text: string) {
  if (scope) {
    listeners.get(scope)?.forEach((listener) => listener(text))
  }
}

/** The local display text only identifies a receipt. Neither text nor draft contents cross the wire. */
export function suggestionViewer(scope: string, supported: boolean | Promise<boolean>) {
  let enabled = supported === true
  let suggestion: AgentSessionPromptSuggestion | null = null
  let accepted: string | undefined
  let displayed: string | undefined
  return {
    observe(value: AgentSessionPromptSuggestion | null) {
      if (value?.id !== suggestion?.id) {
        accepted = displayed = undefined
      }
      suggestion = value
    },
    read(shown: boolean): AgentSessionSuggestionFeedback | undefined {
      if (!enabled) {
        return undefined
      }
      const group = surfaces.get(scope)
      let ready = false
      if (group) {
        for (const surface of group) {
          ready ||= surface.ready
          if (shown && suggestion && surface.visible === suggestion.text) {
            displayed = suggestion.id
          }
        }
      }
      return { ready: ready && !accepted, displayed, accepted }
    },
    subscribe(change: () => void) {
      const group = listeners.get(scope) ?? new Set<Listener>()
      const listener = (text?: string) => {
        if (text && text === suggestion?.text) {
          displayed = accepted = suggestion.id
        }
        change()
      }
      listeners.set(scope, group)
      group.add(listener)
      if (typeof supported !== 'boolean') {
        void supported.then(
          (ok) => {
            enabled = ok
            if (ok && group.has(listener)) {
              change()
            }
          },
          () => {}
        )
      }
      return () => {
        group.delete(listener)
        if (!group.size) {
          listeners.delete(scope)
        }
      }
    }
  }
}

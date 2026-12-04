// The host's answers on whether it holds a request for the chat showing it, kept so a row read once
// is not read again. A request's chat never changes. Past the cap the oldest answer no mounted row
// shows is dropped, as answers come and as rows unmount; a shown row keeps its own. An answer redraws
// only the rows showing that request.

export type BotRequestMailAnswers = {
  /** True when the host holds the request for this chat. */
  confirmed: (key: string) => boolean
  /** True when the caller should ask the host now: no answer yet and no read under way. */
  startAsking: (key: string) => boolean
  /** The host's answer; undefined when it could not be read, so a later mount asks again. */
  settle: (key: string, confirmed: boolean | undefined) => void
  subscribe: (key: string, listener: () => void) => () => void
  /** A mounted row showing this request; the returned call is its unmount. */
  show: (key: string) => () => void
  size: () => number
}

export function createBotRequestMailAnswers(max = 500): BotRequestMailAnswers {
  const held = new Map<string, boolean>()
  const asking = new Set<string>()
  const shown = new Map<string, number>()
  const listeners = new Map<string, Set<() => void>>()

  const trim = (): void => {
    for (const key of held.keys()) {
      if (held.size <= max) {
        return
      }
      if (!shown.has(key)) {
        held.delete(key)
      }
    }
  }

  return {
    confirmed: (key) => held.get(key) === true,
    startAsking: (key) => {
      if (held.has(key) || asking.has(key)) {
        return false
      }
      asking.add(key)
      return true
    },
    settle: (key, confirmed) => {
      asking.delete(key)
      if (confirmed === undefined) {
        return
      }
      // Newest last, so the oldest unshown answer is dropped first.
      held.delete(key)
      held.set(key, confirmed)
      trim()
      for (const listener of listeners.get(key) ?? []) {
        listener()
      }
    },
    subscribe: (key, listener) => {
      let rows = listeners.get(key)
      if (!rows) {
        rows = new Set()
        listeners.set(key, rows)
      }
      const own = rows
      own.add(listener)
      return () => {
        own.delete(listener)
        if (own.size === 0 && listeners.get(key) === own) {
          listeners.delete(key)
        }
      }
    },
    show: (key) => {
      shown.set(key, (shown.get(key) ?? 0) + 1)
      return () => {
        const rows = (shown.get(key) ?? 1) - 1
        if (rows > 0) {
          shown.set(key, rows)
        } else {
          shown.delete(key)
        }
        trim()
      }
    },
    size: () => held.size
  }
}

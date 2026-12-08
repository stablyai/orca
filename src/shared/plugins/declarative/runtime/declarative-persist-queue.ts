import { persistedEntry, type OrcaAtom, type OrcaPersistedEntry } from './declarative-atoms'
import { assertPlainJson } from './declarative-evaluate'

const PERSIST_DEBOUNCE_MS = 400

/** Collects persisted atoms that changed and posts them in one batch, a moment later. */
export function createPersistQueue(options: {
  post: (entries: OrcaPersistedEntry[]) => void
  report: (error: unknown) => void
}): {
  add: (atom: OrcaAtom<unknown>) => void
  /** Whether a changed atom with this key waits for the next flush. */
  holds: (key: string) => boolean
  /** Forgets a waiting change of this key, so the next flush does not write it. */
  drop: (key: string) => void
  flush: () => void
} {
  const pending = new Map<string, OrcaAtom<unknown>>()
  let timer: ReturnType<typeof setTimeout> | null = null

  function flush(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const entries: OrcaPersistedEntry[] = []
    for (const target of pending.values()) {
      const entry = persistedEntry(target)
      if (!entry) {
        continue
      }
      try {
        assertPlainJson(entry.value, `persisted atom "${entry.key}"`)
        entries.push(entry)
      } catch (error) {
        options.report(error)
      }
    }
    pending.clear()
    if (entries.length > 0) {
      options.post(entries)
    }
  }

  return {
    add(target) {
      const key = persistedEntry(target)?.key
      if (key === undefined) {
        return
      }
      pending.set(key, target)
      timer ??= setTimeout(flush, PERSIST_DEBOUNCE_MS)
    },
    holds: (key) => pending.has(key),
    drop: (key) => {
      pending.delete(key)
    },
    flush
  }
}

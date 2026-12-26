// One read of a computer's New bot agent choices, shared by every offer card on that computer: each
// read probes the computer's agents, and a chat can show many cards.
const FRESH_MS = 60_000

export type BotOfferReadEntry<V> = {
  read: Promise<V>
  settledAt: number | null
  value?: V
  kept?: boolean
}

export type BotOfferReadStore<K, V> = {
  get: (key: K) => BotOfferReadEntry<V> | undefined
  set: (key: K, entry: BotOfferReadEntry<V>) => void
  delete: (key: K) => void
  /** A Map's, so answers past their minute can be dropped; a WeakMap drops them with their key. */
  entries?: () => IterableIterator<[K, BotOfferReadEntry<V>]>
}

/** Drops the kept answer only when it is still the specific settled `stale` answer; pending
 *  replacement reads and newer answers stay in the store. */
export function forgetSettledBotOfferRead<K, V>(
  store: BotOfferReadStore<K, V>,
  key: K,
  stale: V
): void {
  const kept = store.get(key)
  if (kept && kept.settledAt !== null && Object.is(kept.value, stale)) {
    store.delete(key)
  }
}

/** `read(key)`, shared while it runs and for a minute after it answers; an answer `keep` refuses (a
 *  failed check) is read again by the next caller, unless that one `holdsAnswer` to fall back on. */
export function sharedBotOfferRead<K, V>(
  store: BotOfferReadStore<K, V>,
  key: K,
  read: () => Promise<V>,
  keep: (value: V) => boolean,
  now: () => number = Date.now,
  holdsAnswer = false
): Promise<V> {
  const kept = store.get(key)
  if (
    kept &&
    (kept.settledAt === null || (now() - kept.settledAt < FRESH_MS && (kept.kept || holdsAnswer)))
  ) {
    return kept.read
  }
  if (store.entries) {
    // On a miss only: a computer no card asks about any more keeps no answer past its minute.
    for (const [other, entry] of store.entries()) {
      if (entry.settledAt !== null && now() - entry.settledAt >= FRESH_MS) {
        store.delete(other)
      }
    }
  }
  const entry: BotOfferReadEntry<V> = {
    settledAt: null,
    read: read().then((value) => {
      if (store.get(key) === entry) {
        entry.value = value
        entry.settledAt = now()
        entry.kept = keep(value)
      }
      return value
    })
  }
  store.set(key, entry)
  return entry.read
}

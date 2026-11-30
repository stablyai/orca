// One read of a computer's New bot agent choices, shared by every offer card on that computer: each
// read probes the computer's agents, and a chat can show many cards.
const FRESH_MS = 60_000

type Entry<V> = { read: Promise<V>; settledAt: number | null }

export type BotOfferReadStore<K, V> = {
  get: (key: K) => Entry<V> | undefined
  set: (key: K, entry: Entry<V>) => void
  delete: (key: K) => void
}

/** `read(key)`, shared while it runs and for a minute after it answers; an answer `keep` refuses (a
 *  failed check) is read again by the next caller. */
export function sharedBotOfferRead<K, V>(
  store: BotOfferReadStore<K, V>,
  key: K,
  read: () => Promise<V>,
  keep: (value: V) => boolean,
  now: () => number = Date.now
): Promise<V> {
  const kept = store.get(key)
  if (kept && (kept.settledAt === null || now() - kept.settledAt < FRESH_MS)) {
    return kept.read
  }
  if (store instanceof Map) {
    // On a miss only: a computer no card asks about any more keeps no answer past its minute.
    for (const [other, entry] of store as Map<K, Entry<V>>) {
      if (entry.settledAt !== null && now() - entry.settledAt >= FRESH_MS) {
        store.delete(other)
      }
    }
  }
  const entry: Entry<V> = {
    settledAt: null,
    read: read().then((value) => {
      if (store.get(key) === entry) {
        if (keep(value)) {
          entry.settledAt = now()
        } else {
          store.delete(key)
        }
      }
      return value
    })
  }
  store.set(key, entry)
  return entry.read
}

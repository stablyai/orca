const newestPress = new Map<string, unknown>()

/** Starts a press on the switch `key` names; the answer tells whether the newest press on it is still this one, or one for the same `choice`. */
export function beginPress(key: string, choice: unknown = Symbol(key)): () => boolean {
  newestPress.set(key, choice)
  return () => newestPress.get(key) === choice
}

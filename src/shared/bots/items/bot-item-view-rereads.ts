// Each open item view's read of what changed, by item: a refusal that outlives the view it was sent
// from (Back, then the item again) re-reads the view open now. `key`: one item on one host.
const rereads = new Map<string, Set<() => void>>()

/** Adds an open view's re-read; the returned function removes it when the view closes. */
export function addBotItemViewReread(key: string, reread: () => void): () => void {
  const views = rereads.get(key) ?? new Set()
  views.add(reread)
  rereads.set(key, views)
  return () => {
    views.delete(reread)
    if (views.size === 0 && rereads.get(key) === views) {
      rereads.delete(key)
    }
  }
}

/** Whether a view of the item is open. */
export function hasBotItemView(key: string): boolean {
  return rereads.has(key)
}

/** Re-reads what changed on the item in each of its open views, as a host's change notice does. */
export function rereadBotItemViews(key: string): void {
  rereads.get(key)?.forEach((reread) => reread())
}

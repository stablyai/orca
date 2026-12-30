// Active linked worker count for open Bot Items: deduplicates follow-up/retry chains and
// excludes finished, failed, stopped, idle, and unreadable workers.
import { isOpenBotItemStatus, type BotItem, type BotItemLinkView } from './bot-items'

type DispatchLink = Extract<BotItemLinkView, { kind: 'dispatch' }>

const MAX_CHAIN_HOPS = 100

/** Walk `latest` pointers transitively so partial or multi-step chains collapse to one worker id. */
function resolveDispatchChainId(start: string, nextByRef: ReadonlyMap<string, string>): string {
  let current = start
  const visited = new Set<string>([current])
  while (visited.size < MAX_CHAIN_HOPS) {
    const next = nextByRef.get(current)
    if (!next || visited.has(next)) {
      break
    }
    visited.add(next)
    current = next
  }
  return current
}

/** Confirmed running (non-idle) linked worker count for an open item; 0 when closed or unavailable. */
export function botItemActiveWorkerCount(
  item: Pick<BotItem, 'status' | 'links'>,
  options?: { readonly available?: boolean }
): number {
  if (options?.available === false || !isOpenBotItemStatus(item.status)) {
    return 0
  }
  const dispatchLinks: DispatchLink[] = []
  const nextByRef = new Map<string, string>()
  for (const link of item.links) {
    if (link.kind !== 'dispatch') {
      continue
    }
    dispatchLinks.push(link)
    if (link.latest && link.latest !== link.ref && !nextByRef.has(link.ref)) {
      nextByRef.set(link.ref, link.latest)
    }
  }
  if (dispatchLinks.length === 0) {
    return 0
  }
  // Keep one link per worker lineage; a direct link to the chain head supersedes ancestor entries.
  const byChain = new Map<string, DispatchLink>()
  for (const link of dispatchLinks) {
    const chainId = resolveDispatchChainId(link.latest ?? link.ref, nextByRef)
    const existing = byChain.get(chainId)
    if (!existing || (link.ref === chainId && existing.ref !== chainId)) {
      byChain.set(chainId, link)
    }
  }
  let active = 0
  for (const link of byChain.values()) {
    if (link.state === 'working' && link.idle !== true) {
      active += 1
    }
  }
  return active
}

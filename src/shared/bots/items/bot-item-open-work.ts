// Open work still attached to a bot item: open/draft PRs, live workers, active waits, and open child worktrees.
import { botItemLinksOnePerChain, isLiveBotItemWorker, type BotItemLinkView } from './bot-items'
import {
  matchOpenLinkedWorktrees,
  type BotItemOpenWorktree,
  type BotItemRegisteredWorktree
} from './bot-item-open-worktrees'

export type { BotItemOpenWorktree, BotItemRegisteredWorktree } from './bot-item-open-worktrees'

export type BotItemOpenPullRequest = {
  ref: string
  number: number
  url: string
  state: 'open' | 'draft'
  title: string | null
}
export type BotItemOpenWorker = {
  ref: string
  latest: string | null
  title: string | null
  state: 'working' | 'unknown'
}
export type BotItemOpenAutomation = { ref: string; name: string | null }
export type BotItemOpenWork = {
  pullRequests: BotItemOpenPullRequest[]
  workers: BotItemOpenWorker[]
  automations: BotItemOpenAutomation[]
  worktrees: BotItemOpenWorktree[]
}

/** Derives open/draft PRs, live workers, active waits, and open child worktrees from joined item links. */
export function botItemOpenWork(
  links: readonly BotItemLinkView[],
  registeredWorktrees: readonly BotItemRegisteredWorktree[] = [],
  baseDir?: string
): BotItemOpenWork {
  const pullRequests: BotItemOpenPullRequest[] = []
  const workers: BotItemOpenWorker[] = []
  const automations: BotItemOpenAutomation[] = []
  const seenPrs = new Set<string>()
  const seenWaits = new Set<string>()
  const addPr = (pr: Extract<BotItemLinkView, { kind: 'pr' }>['pr']): void => {
    if (!pr?.shown || (pr.state !== 'open' && pr.state !== 'draft')) {
      return
    }
    const key = pr.ref.toLowerCase()
    if (!seenPrs.has(key)) {
      seenPrs.add(key)
      pullRequests.push({
        ref: pr.ref,
        number: pr.number,
        url: pr.url,
        state: pr.state,
        title: pr.title ?? null
      })
    }
  }
  for (const link of botItemLinksOnePerChain(links)) {
    if (link.kind === 'dispatch') {
      if (isLiveBotItemWorker(link.state)) {
        const state = link.state === 'unknown' ? 'unknown' : 'working'
        workers.push({ ref: link.ref, latest: link.latest, title: link.title, state })
      }
      addPr(link.pr)
    } else if (link.kind === 'pr') {
      addPr(link.pr)
    } else if (link.kind === 'automation' && link.active && !seenWaits.has(link.ref)) {
      seenWaits.add(link.ref)
      automations.push({ ref: link.ref, name: link.name })
    }
  }
  const worktrees = matchOpenLinkedWorktrees(links, registeredWorktrees, undefined, baseDir)
  return { pullRequests, workers, automations, worktrees }
}

export const hasBotItemOpenWork = (w: BotItemOpenWork): boolean =>
  w.pullRequests.length > 0 ||
  w.workers.length > 0 ||
  w.automations.length > 0 ||
  w.worktrees.length > 0

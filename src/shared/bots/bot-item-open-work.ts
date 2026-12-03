// Open work still attached to a bot item: open/draft PRs, live workers, and active wait automations.
import {
  botItemLinksOnePerChain,
  isLiveBotItemWorker,
  isOpenBotItemStatus,
  type BotItem,
  type BotItemLinkView
} from './bot-items'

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
}

/** Derives open/draft PRs, live workers, and active waits from joined item links. */
export function botItemOpenWork(links: readonly BotItemLinkView[]): BotItemOpenWork {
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
  return { pullRequests, workers, automations }
}

export const hasBotItemOpenWork = (w: BotItemOpenWork): boolean =>
  w.pullRequests.length > 0 || w.workers.length > 0 || w.automations.length > 0

export const openWorkForClosingItems = (
  items: readonly Pick<BotItem, 'status' | 'links'>[]
): BotItemOpenWork =>
  botItemOpenWork(items.flatMap((i) => (isOpenBotItemStatus(i.status) ? i.links : [])))

export type BotItemOpenWorkPreviewRow =
  | { key: string; kind: 'draft_pr' | 'open_pr'; number: number; title: string | null }
  | { key: string; kind: 'worker'; label: string }
  | { key: string; kind: 'wait'; label: string }

type CloseTranslate = (
  key: string,
  defaultValue: string,
  options?: Record<string, string | number>
) => string

const OPEN_WORK_KIND_COPY: Record<BotItemOpenWorkPreviewRow['kind'], [string, string]> = {
  draft_pr: ['bots.items.closeGuard.draftPr', 'Draft PR'],
  open_pr: ['bots.items.closeGuard.openPr', 'Open PR'],
  worker: ['bots.items.closeGuard.liveWorker', 'Live worker'],
  wait: ['bots.items.closeGuard.activeWait', 'Active wait']
}

export const botItemOpenWorkKindLabel = (
  kind: BotItemOpenWorkPreviewRow['kind'],
  t: CloseTranslate
): string => t(OPEN_WORK_KIND_COPY[kind][0], OPEN_WORK_KIND_COPY[kind][1])

export function botItemCloseConfirmTitle(
  to: 'done' | 'canceled',
  items: readonly Pick<BotItem, 'title'>[],
  t: CloseTranslate
): string {
  const count = items.length
  const title = items[0]?.title ?? ''
  if (to === 'done') {
    return count === 1
      ? t('bots.items.closeGuard.doneOne', 'Mark “{{title}}” done?', { title })
      : t('bots.items.closeGuard.doneMany', 'Mark {{count}} items done?', { count })
  }
  return count === 1
    ? t('bots.items.closeGuard.cancelOne', 'Cancel “{{title}}”?', { title })
    : t('bots.items.closeGuard.cancelMany', 'Cancel {{count}} items?', { count })
}

/** Slices open-work blockers to at most `limit` rows before UI translation/formatting. */
export function botItemOpenWorkPreviewRows(
  work: BotItemOpenWork,
  limit: number
): { rows: BotItemOpenWorkPreviewRow[]; hidden: number } {
  const total = work.pullRequests.length + work.workers.length + work.automations.length
  const rows: BotItemOpenWorkPreviewRow[] = []
  const take = (row: BotItemOpenWorkPreviewRow): boolean =>
    rows.length < limit && (rows.push(row), true)
  for (const { ref, state, number, title } of work.pullRequests) {
    if (
      !take({ key: `pr:${ref}`, kind: state === 'draft' ? 'draft_pr' : 'open_pr', number, title })
    ) {
      return { rows, hidden: total - rows.length }
    }
  }
  for (const { ref, latest, title } of work.workers) {
    if (!take({ key: `worker:${latest ?? ref}`, kind: 'worker', label: title ?? latest ?? ref })) {
      return { rows, hidden: total - rows.length }
    }
  }
  for (const { ref, name } of work.automations) {
    if (!take({ key: `wait:${ref}`, kind: 'wait', label: name ?? ref })) {
      return { rows, hidden: total - rows.length }
    }
  }
  return { rows, hidden: total - rows.length }
}

// The PRs and issues an item links, named `owner/repo#n` for its question card, its Needs you row and
// its Activity's linked lines, on desktop and phone.
import { botItemLinksByImportance } from './bot-item-link-order'
import { botItemGitHubRefOfUrl } from './bot-item-link-names'
import type { BotItemGitHubRow } from './bot-item-link-rows'
import { botItemPrUrl, parseBotItemPrRef, type BotItemLinkView } from './bot-items'

/** How many a card shows before it counts the rest. */
export const BOT_ITEM_WORK_LINKS_SHOWN = 3

// Every linked line of an item asks again: ranked once per read of its links.
const byLinks = new WeakMap<readonly BotItemLinkView[], BotItemGitHubRow[]>()

function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/** An item's PRs and issues: open and draft PRs first, each tier newest first. */
export function botItemWorkLinks(links: readonly BotItemLinkView[]): BotItemGitHubRow[] {
  let rows = byLinks.get(links)
  if (!rows) {
    // Web URLs only: the phone hands a URL to the system, which takes any scheme.
    rows = botItemLinksByImportance(links).flatMap((row) =>
      row.kind === 'github' && isWebUrl(row.url) ? [row] : []
    )
    byLinks.set(links, rows)
  }
  return rows
}

export type BotItemLinkedRef = {
  /** `owner/repo#n` for a PR or issue; otherwise the URL, path or word itself. */
  text: string
  /** What a click opens: an http(s) URL only. */
  url: string | null
  /** The item's current read of that PR or issue, for its state. */
  row: BotItemGitHubRow | null
}

function gitHubRef(
  type: 'pr' | 'issue',
  repo: string,
  number: number,
  url: string,
  rows: readonly BotItemGitHubRow[]
): BotItemLinkedRef {
  const row = rows.find(
    (entry) =>
      entry.type === type &&
      entry.number === number &&
      entry.repo.toLowerCase() === repo.toLowerCase()
  )
  return { text: `${repo}#${number}`, url, row: row ?? null }
}

/** A linked event's stored `kind:ref` word, read against the item's PRs and issues. */
export function botItemLinkedRef(
  word: string,
  rows: readonly BotItemGitHubRow[]
): BotItemLinkedRef {
  const cut = word.indexOf(':')
  const kind = word.slice(0, cut)
  const ref = word.slice(cut + 1)
  if (kind === 'pr') {
    const pr = parseBotItemPrRef(ref)
    const url = botItemPrUrl(ref)
    return pr && url
      ? gitHubRef('pr', pr.repo, pr.number, url, rows)
      : { text: word, url: null, row: null }
  }
  if (kind === 'url') {
    const url = isWebUrl(ref) ? ref : null
    const github = url ? botItemGitHubRefOfUrl(url) : null
    return url && github
      ? gitHubRef(github.type, github.repo, github.number, url, rows)
      : { text: ref, url, row: null }
  }
  return { text: kind === 'file' ? ref : word, url: null, row: null }
}

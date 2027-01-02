import type { BotChatTranslate as Translate } from '../chat-tree/bot-chat-tree'
import { botItemGitHubRef, botItemLinkRows, type BotItemGitHubRow } from './bot-item-link-rows'
import { isBotItemLive, type BotItem, type BotItemLinkView } from './bot-items'

export function botItemPrRows(links: readonly BotItemLinkView[]): BotItemGitHubRow[] {
  return botItemLinkRows(links).filter(
    (row): row is BotItemGitHubRow => row.kind === 'github' && row.type === 'pr'
  )
}

/** In progress with no worker running, whose chip says enough, and no note of what it waits on. */
export function botItemMayShowPrLine(item: Pick<BotItem, 'status' | 'links' | 'wait'>): boolean {
  return item.status === 'working' && !item.wait && !isBotItemLive(item)
}

/** Which pull request the item waits for. `prs`: as their chips show them, so the two never disagree;
 *  one whose state or checks no chip knows says nothing. */
export function botItemPrLine(
  item: Pick<BotItem, 'status' | 'links' | 'wait'>,
  prs: readonly BotItemGitHubRow[],
  t: Translate
): string | null {
  const open = botItemMayShowPrLine(item) ? prs.filter(({ state }) => state === 'open') : []
  const pr =
    open.findLast(({ checks }) => checks === 'pending') ??
    open.findLast(({ checks }) => checks === 'failure') ??
    open.findLast(({ checks }) => checks !== null)
  if (!pr) {
    return null
  }
  const ref = botItemGitHubRef(pr)
  return pr.checks === 'pending'
    ? t('bots.items.now.checksRunning', 'Waiting for checks on {{ref}}', { ref })
    : pr.checks === 'failure'
      ? t('bots.items.now.checksFailed', 'Checks failed on {{ref}}', { ref })
      : t('bots.items.now.notMerged', "{{ref}} isn't merged yet", { ref })
}

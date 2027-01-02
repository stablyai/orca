// The last line of an In progress item's Activity: what the item waits for now, if anything. Read
// from the item's links and its chat each time and never stored. Null whenever Orca doesn't know.
import type { AgentSessionStatusSummary } from '../../agent-session/agent-session-wire'
import { structuredAgentSessionAgentStatus } from '../../agent-session/view/structured-agent-session-agent-status'
import type { BotChatTranslate as Translate } from '../chat-tree/bot-chat-tree'
import { usageLimitStopOf } from '../core/bot-usage-limit-stop'
import { botItemGitHubRef, botItemLinkRows, type BotItemGitHubRow } from './bot-item-link-rows'
import { isBotItemLive, isBotItemSnoozed, type BotItem, type BotItemLinkView } from './bot-items'

/** How old a pull request's read may be to still be said as now. */
const READ_FRESH_MS = 5 * 60_000

/** `live`: something really goes on, so the line has the spinner. */
export type BotItemNow = { text: string; live: boolean }

/** The item's pull requests that can still change, as rows a newer read can replace. */
export function botItemOpenPrRows(links: readonly BotItemLinkView[]): BotItemGitHubRow[] {
  return botItemLinkRows(links).flatMap((row) =>
    row.kind === 'github' && row.type === 'pr' ? [row] : []
  )
}

/** The chat's turn is over, nothing it started still runs, and nothing is due to start it again. */
export function isBotItemChatQuiet(
  chat: AgentSessionStatusSummary | undefined,
  now: number
): boolean {
  return (
    chat?.status === 'idle' &&
    chat.hostExecutionPhase !== 'starting' &&
    chat.restartResume?.phase !== 'queued' &&
    chat.restartResume?.phase !== 'starting' &&
    usageLimitStopOf(chat, now) === null &&
    structuredAgentSessionAgentStatus({
      status: chat.status,
      awaitsAnswer: chat.awaitsAnswer,
      childWork: chat.children ?? chat.backgroundTasks
    }).state === 'done'
  )
}

export function botItemNow(
  item: Pick<BotItem, 'status' | 'links' | 'snoozedUntil' | 'commentMail'>,
  prs: readonly BotItemGitHubRow[],
  chatQuiet: boolean,
  now: number,
  t: Translate
): BotItemNow | null {
  if (item.status !== 'working' || isBotItemSnoozed(item, now)) {
    return null
  }
  // A running worker's chip says it already.
  if (isBotItemLive(item)) {
    return null
  }
  const open = prs.filter((pr) => pr.state !== 'merged' && pr.state !== 'closed')
  // Either way round: a paired computer's clock can differ from this one's.
  const read = open.filter(
    (pr) =>
      pr.state === 'open' && pr.checkedAt !== null && Math.abs(now - pr.checkedAt) < READ_FRESH_MS
  )
  const pr =
    read.findLast(({ checks }) => checks === 'pending') ??
    read.findLast(({ checks }) => checks === 'failure') ??
    read.at(-1)
  if (pr) {
    const ref = botItemGitHubRef(pr)
    return pr.checks === 'pending'
      ? {
          live: true,
          text: t('bots.items.now.checksRunning', 'Waiting for checks on {{ref}}', { ref })
        }
      : {
          live: false,
          text:
            pr.checks === 'failure'
              ? t('bots.items.now.checksFailed', 'Checks failed on {{ref}}', { ref })
              : t('bots.items.now.notMerged', "{{ref}} isn't merged yet", { ref })
        }
  }
  const mayMoveOn =
    open.length > 0 ||
    (item.commentMail !== undefined && !item.commentMail.read) ||
    item.links.some(
      (link) =>
        (link.kind === 'automation' && link.active) ||
        (link.kind === 'dispatch' && link.pr?.shown === false)
    )
  return chatQuiet && !mayMoveOn
    ? { live: false, text: t('bots.items.now.nothing', 'Nothing running') }
    : null
}

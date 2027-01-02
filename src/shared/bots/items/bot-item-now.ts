// The last line of an In progress item's Activity: what goes on now, or what the item waits for. Read
// from the item's links and its chat each time and never stored. Null whenever Orca doesn't know.
import type { AgentSessionStatusSummary } from '../../agent-session/agent-session-wire'
import { structuredAgentSessionAgentStatus } from '../../agent-session/view/structured-agent-session-agent-status'
import type { BotChatTranslate as Translate } from '../chat-tree/bot-chat-tree'
import { botItemLinkRows, type BotItemGitHubRow } from './bot-item-link-rows'
import {
  botItemLinksOnePerChain,
  isBotItemLive,
  isBotItemSnoozed,
  type BotItem,
  type BotItemLinkView
} from './bot-items'

/** How old a pull request's read may be to still be said as now. */
const READ_FRESH_MS = 5 * 60_000

/** `live`: something really goes on, so the line has the spinner. `prUrl`: the pull request it names. */
export type BotItemNow = { text: string; live: boolean; prUrl?: string }

/** The item's pull requests that can still change, as rows a newer read can replace. */
export function botItemOpenPrRows(links: readonly BotItemLinkView[]): BotItemGitHubRow[] {
  return botItemLinkRows(links).flatMap((row) =>
    row.kind === 'github' && row.type === 'pr' ? [row] : []
  )
}

/** The chat's turn is over and nothing it started still runs. */
export function isBotItemChatQuiet(chat: AgentSessionStatusSummary | undefined): boolean {
  return (
    chat?.status === 'idle' &&
    chat.hostExecutionPhase !== 'starting' &&
    structuredAgentSessionAgentStatus({
      status: chat.status,
      childWork: chat.children ?? chat.backgroundTasks
    }).state === 'done'
  )
}

export function botItemNow(
  item: Pick<BotItem, 'status' | 'links' | 'snoozedUntil'>,
  prs: readonly BotItemGitHubRow[],
  chatQuiet: boolean,
  now: number,
  t: Translate
): BotItemNow | null {
  if (item.status !== 'working' || isBotItemSnoozed(item, now)) {
    return null
  }
  const workers = botItemLinksOnePerChain(item.links).flatMap((link) =>
    link.kind === 'dispatch' && link.state === 'working' && !link.idle ? [link] : []
  )
  if (workers.length > 0) {
    const [{ title, ref }] = workers
    return {
      live: true,
      text:
        workers.length === 1
          ? t('bots.items.now.workerRunning', '{{title}} is running', { title: title ?? ref })
          : t('bots.items.now.workersRunning', '{{total}} workers are running', {
              total: workers.length
            })
    }
  }
  if (isBotItemLive(item)) {
    return null
  }
  const open = prs.filter((pr) => pr.state !== 'merged' && pr.state !== 'closed')
  // Either way round: a paired computer's clock can differ from this one's.
  const read = open.filter(
    (pr) =>
      pr.state !== null && pr.checkedAt !== null && Math.abs(now - pr.checkedAt) < READ_FRESH_MS
  )
  const pr =
    read.findLast(({ checks }) => checks === 'pending') ??
    read.findLast(({ checks }) => checks === 'failure') ??
    read.at(-1)
  if (pr) {
    const { number, url: prUrl } = pr
    return pr.checks === 'pending'
      ? {
          live: true,
          prUrl,
          text: t('bots.items.now.checksRunning', 'Waiting for checks on #{{number}}', { number })
        }
      : {
          live: false,
          prUrl,
          text:
            pr.checks === 'failure'
              ? t('bots.items.now.checksFailed', 'Checks failed on #{{number}}', { number })
              : t('bots.items.now.notMerged', "#{{number}} isn't merged yet", { number })
        }
  }
  const mayMoveOn =
    open.length > 0 ||
    item.links.some(
      (link) =>
        (link.kind === 'automation' && link.active) ||
        (link.kind === 'dispatch' && link.pr?.shown === false)
    )
  return chatQuiet && !mayMoveOn
    ? { live: false, text: t('bots.items.now.nothing', 'Nothing running') }
    : null
}

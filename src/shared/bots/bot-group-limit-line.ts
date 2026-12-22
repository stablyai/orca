import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import { readWholeAgentSessionFailureFact } from '../agent-session/failures/agent-session-failure'
import { formatUsageLimitResetClock } from '../agent-session/failures/agent-session-usage-limit'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import type { BotChatTranslate as Translate } from './bot-chat-tree'
import { usageLimitStopOf } from './bot-usage-limit-stop'

export function isBotGroupLimitRow({ body }: AgentJournalRenderItem): boolean {
  return (
    body.kind === 'status' &&
    readWholeAgentSessionFailureFact(body.failure)?.kind === 'usageLimitReached'
  )
}

/** The member turn a usage limit ended, until Orca carries its answer on. */
export function botGroupLimitTurn(items: readonly AgentJournalRenderItem[]): string | null {
  const turn = items.find((item) => item.body.kind === 'turn')
  return turn?.body.kind === 'turn' &&
    turn.body.state !== 'running' &&
    items.some(isBotGroupLimitRow)
    ? turn.itemId
    : null
}

/** "Usage limit reached · Continues at 3:18 AM": that time only while the host will continue this turn. */
export function botGroupLimitText(
  t: Translate,
  turnItemId: string,
  cut: AgentSessionStatusSummary['usageLimitContinue'],
  now: number,
  locale?: string
): string {
  const reached = t('bots.usageLimit.reachedTitle', 'Usage limit reached')
  const stop =
    cut?.turnItemId === turnItemId ? usageLimitStopOf({ usageLimitContinue: cut }, now) : null
  if (!stop) {
    return reached
  }
  const time = formatUsageLimitResetClock(stop.at, now, locale)
  return `${reached} · ${
    stop.auto
      ? t('bots.usageLimit.continuesAt', 'Continues at {{time}}', { time })
      : t('bots.usageLimit.resetsDetail', 'Resets {{time}}', { time })
  }`
}

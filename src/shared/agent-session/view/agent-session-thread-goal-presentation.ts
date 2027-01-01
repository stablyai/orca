import { englishTranslate, type CopyTranslate } from '../../i18n/english-translate'
import { formatNativeChatDuration } from '../../native-chat/transcript/turns/native-chat-duration'
import type { AgentJournalThreadGoalStatus } from '../journal/agent-session-journal-types'

export type AgentSessionThreadGoalStatusLabel =
  | 'pursuing'
  | 'set'
  | 'paused'
  | 'blocked'
  | 'limited'

/** Active goals read as pursued only during a running turn; between turns they remain set. Completed goals show nothing. */
export function agentSessionThreadGoalStatusLabel(
  status: AgentJournalThreadGoalStatus,
  working: boolean
): AgentSessionThreadGoalStatusLabel | null {
  switch (status) {
    case 'active':
      return working ? 'pursuing' : 'set'
    case 'paused':
      return 'paused'
    case 'blocked':
      return 'blocked'
    case 'usageLimited':
    case 'budgetLimited':
      return 'limited'
    case 'complete':
      return null
  }
}

/** From an hour up, the seconds are dropped. */
export function formatAgentSessionThreadGoalElapsed(
  totalSeconds: number,
  t: CopyTranslate = englishTranslate
): string {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const elapsed =
    hours > 0
      ? t('components.native-chat.duration.hoursMinutes', '{{hours}}h {{minutes}}m', {
          hours,
          minutes
        })
      : formatNativeChatDuration(seconds, t)
  // The open goal wraps; don't let it break at the space between a number and its unit.
  return elapsed.replace(/(\d) /g, '$1\u00a0')
}

// What a usage-limit row says about the host's automatic continue; only the host decides sends.

import type { AgentSessionStatusSummary } from '../../../agent-session/agent-session-wire'
import type { NativeChatUsageLimitCut } from './native-chat-usage-limit-cut'

type PublishedUsageLimitContinue = AgentSessionStatusSummary['usageLimitContinue']
type NativeChatUsageLimitContinueState = NonNullable<PublishedUsageLimitContinue>['state']
export type NativeChatUsageLimitAutoContinueKind = 'off' | 'scheduled' | 'cancelled'

type UsageLimitSummary = Pick<AgentSessionStatusSummary, 'usageLimitContinue' | 'usageLimitPick'>

type CutKey = Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'> | null | undefined

const publishedForCut = (published: PublishedUsageLimitContinue, cut: CutKey) =>
  cut?.resetsAt !== undefined &&
  published !== undefined &&
  published.turnItemId === cut.turnItemId &&
  published.resetsAt === cut.resetsAt
    ? published
    : undefined

/** The reset the host keys this cut by: its own, or, when it has none, the time the chat moved to
 *  another account, which the host publishes for the cut's turn. */
export function usageLimitContinueResetForCut(
  published: PublishedUsageLimitContinue,
  cut: CutKey
): number | undefined {
  return (
    cut?.resetsAt ??
    (cut && published?.turnItemId === cut.turnItemId ? published.resetsAt : undefined)
  )
}

/** The host's published state for exactly this cut; undefined when it speaks of another one. */
export function usageLimitContinueStateForCut(
  published: PublishedUsageLimitContinue,
  cut: CutKey
): NativeChatUsageLimitContinueState | undefined {
  return publishedForCut(published, cut)?.state
}

/** When Orca continues this cut: a later reset the account still shows spent, or earlier after a switch. */
export function usageLimitContinueAtForCut(
  published: PublishedUsageLimitContinue,
  cut: CutKey
): number | undefined {
  return publishedForCut(published, cut)?.continueAt ?? cut?.resetsAt
}

/** Projected earlier reset among other cooling-down accounts when automatic switching is on. */
export function usageLimitSwitchResetAtForCut(
  published: PublishedUsageLimitContinue,
  cut: CutKey
): number | undefined {
  return publishedForCut(published, cut)?.switchResetAt
}

/** The account the chat moved to while that account is itself out of quota, for this cut. */
export function usageLimitLimitedAccountForCut(
  published: PublishedUsageLimitContinue,
  cut: CutKey
): string | undefined {
  return publishedForCut(published, cut)?.limitedAccount
}

/** The sign-in method that account's label names, for this cut. */
export function usageLimitLimitedAccountMethodForCut(
  published: PublishedUsageLimitContinue,
  cut: CutKey
): NonNullable<PublishedUsageLimitContinue>['limitedAccountMethod'] {
  return publishedForCut(published, cut)?.limitedAccountMethod
}

/** The picked account a waiting turn has no known room on; Continue still tries it. */
export function usageLimitPickForTurn(
  summary: UsageLimitSummary | undefined,
  turnItemId: string | null | undefined
): AgentSessionStatusSummary['usageLimitPick'] {
  return summary?.usageLimitPick?.turnItemId === turnItemId ? summary?.usageLimitPick : undefined
}

/** The published state, or `scheduled` while a try on a picked account is planned: the host counts
 *  that wait as off until the first reset. */
export function usageLimitAutoStateForCut(
  summary: UsageLimitSummary | undefined,
  cut: CutKey
): NativeChatUsageLimitContinueState | undefined {
  return usageLimitPickForTurn(summary, cut?.turnItemId)?.autoAt !== undefined
    ? 'scheduled'
    : usageLimitContinueStateForCut(summary?.usageLimitContinue, cut)
}

/** Null hides the line. "Off" only points at this machine's own setting, so other hosts hide it. */
export function nativeChatUsageLimitAutoContinueKind(
  state: NativeChatUsageLimitContinueState | undefined,
  { schedulable, localHost }: { schedulable: boolean; localHost: boolean }
): NativeChatUsageLimitAutoContinueKind | null {
  if (state === undefined || !schedulable) {
    return null
  }
  if (state === 'off') {
    return localHost ? 'off' : null
  }
  return state === 'scheduled' ? 'scheduled' : 'cancelled'
}

/** Settled facts that leave this machine no say in the chat's automatic continue: the host lacks
 *  the feature, or another machine's own setting is off. Loading or unpublished state is not one. */
export function nativeChatUsageLimitAutoContinueUnavailable(
  capability: 'supported' | 'unsupported' | 'unknown',
  state: NativeChatUsageLimitContinueState | undefined,
  { localHost }: { localHost: boolean }
): boolean {
  return (
    capability === 'unsupported' || (capability === 'supported' && state === 'off' && !localHost)
  )
}

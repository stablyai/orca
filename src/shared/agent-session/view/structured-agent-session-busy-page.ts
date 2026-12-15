import type { AgentSessionHistoryPage, AgentSessionLatestTurn } from '../agent-session-wire'
import { structuredSessionBackgroundTasksHoldWork } from './structured-session-background-tasks-view'

type BusyPage = Pick<
  AgentSessionHistoryPage,
  | 'hasNewer'
  | 'backgroundTasks'
  | 'nextQueuedMessageId'
  | 'working'
  | 'goalContinues'
  | 'actionablePromptIds'
> & { latestTurn?: AgentSessionLatestTurn | null }

/** A host page still owns work unless every current-work field explicitly says it stopped. */
export function structuredAgentSessionHistoryPageBusy(page: BusyPage): boolean {
  if (
    page.hasNewer ||
    structuredSessionBackgroundTasksHoldWork(page.backgroundTasks) ||
    page.nextQueuedMessageId != null ||
    page.latestTurn?.turn.state === 'running' ||
    page.latestTurn?.turn.state === 'unverifiable'
  ) {
    return true
  }
  return (
    page.working !== false ||
    page.goalContinues !== false ||
    page.actionablePromptIds?.length !== 0 ||
    page.latestTurn === undefined ||
    page.nextQueuedMessageId === undefined ||
    page.backgroundTasks === undefined
  )
}

// Sidebar/chat list running children from host records; finished history stays in transcripts. Derive on read without storing another roster.

import { settledOwnersOfLiveWork } from './agent-status-child-work-liveness'
import type { AgentChildWorkView } from './agent-status-child-work-view'

/** Include settled owners of live work so monitoring rows retain that work's parent. */
export function agentChildWorkIsRunning(child: {
  settled: boolean
  ownsLiveWork: boolean
}): boolean {
  return !child.settled || child.ownsLiveWork
}

/** A session's running children, in store order: what the sidebar and the strip list. */
export function structuredRunningChildWork(
  views: readonly AgentChildWorkView[]
): AgentChildWorkView[] {
  const owners = settledOwnersOfLiveWork(
    views.map((view) => ({
      id: view.id,
      membership: view.membership,
      ...(view.parentChildWorkId ? { ownerId: view.parentChildWorkId } : {})
    }))
  )
  return views.filter((view) =>
    agentChildWorkIsRunning({
      settled: view.membership === 'settled',
      ownsLiveWork: owners.has(view.id)
    })
  )
}

const FINISHED_RUN_LIMIT = 10
const FINISHED_AGENT_LIMIT = 50

function newestSettled<T extends { settledAt?: number }>(rows: readonly T[], limit: number): T[] {
  return [...rows].sort((a, b) => (a.settledAt ?? 0) - (b.settledAt ?? 0)).slice(-limit)
}

/** The ended workflow runs a chat keeps, oldest first. */
export function newestFinishedRuns<T extends { settledAt?: number; workflow?: unknown }>(
  settled: readonly T[]
): T[] {
  return newestSettled(
    settled.filter((row) => row.workflow !== undefined),
    FINISHED_RUN_LIMIT
  )
}

/** Finished work still worth reaching, oldest first: ended runs, and agents that ended well. A
 *  failed agent has its own row until it is cleared, and a stopped one was the user's to end. */
export function finishedChildWork(views: readonly AgentChildWorkView[]): AgentChildWorkView[] {
  const running = new Set(structuredRunningChildWork(views))
  const settled = views.filter((view) => !running.has(view))
  const agents = settled.filter((view) => view.kind === 'agent' && view.outcome === 'succeeded')
  const kept = [...newestFinishedRuns(settled), ...newestSettled(agents, FINISHED_AGENT_LIMIT)]
  return newestSettled(kept, kept.length)
}

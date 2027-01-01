export const AGENT_FINISH_DROPPED_BREADCRUMB = 'agent_finish_dropped'

/** Why a finished agent turn did not mark its workspace unread. */
export type AgentFinishDropCause =
  | 'fresh-active-hook-status'
  | 'superseded-snapshot'
  | 'muted-workspace'
  | 'coordinator-only-news'
  | 'bot-spawned-news'
  | 'no-live-session'
  | 'unknown-surface'
  | 'superseded-surface'
  | 'viewed'
  | 'pane-pruned-before-quiet-window'
  | 'held-revision-expired'
  | 'pane-not-live'
  | 'hook-lane-disabled'
  | 'turn-end-not-counted'
  | 'restored-unconfirmed'
  | 'host-replay-skipped'
  | 'resume-restatement'
  | 'hook-completion-refused'
  | 'hook-attention-refused'
  | 'multi-agent-final-completion-hold'

/** High-frequency routine finish-drop causes safe to coalesce per cause; rare anomaly/race causes
 *  (e.g. pane-not-live, pane-pruned-before-quiet-window, unknown-surface) stay uncoalesced in traces. */
const EXPECTED_AGENT_FINISH_DROP_CAUSES: ReadonlySet<string> = new Set<AgentFinishDropCause>([
  'viewed',
  'hook-lane-disabled',
  'muted-workspace',
  'resume-restatement',
  'host-replay-skipped',
  'multi-agent-final-completion-hold'
])

export function isExpectedAgentFinishDropCause(cause: unknown): cause is AgentFinishDropCause {
  return typeof cause === 'string' && EXPECTED_AGENT_FINISH_DROP_CAUSES.has(cause)
}

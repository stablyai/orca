/** Share previous-agent reuse policy across desktop/headless hosts; callers supply pane status/liveness. */
import type {
  AgentStatusState,
  AgentType,
  AgentWorkingMode
} from '../../agent-status/contracts/agent-status-types'
import type { AgentMainAgentStatus } from '../../agent-status/lifecycle/main-agent-status'
import { isLeadDoneUnderMonitoring } from '../../agent-status/lifecycle/agent-lead-status-fold'
import { automationRunTurnEnded, type AutomationRun } from './automation-run'
import { automationRunBlockedPrompt } from './automation-run-failure-copy'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import type { WorkspaceRunContext } from '../../work-items/task-source-context'
import { parseExecutionHostId } from '../../execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'
import { windowsDriveSeparatorKey } from '../../terminal/pty/lifecycle/pty-session-id-format'

type AutomationSessionTarget = Pick<WorkspaceRunContext, 'hostId' | 'repoId' | 'path'> & {
  runtimeEnvironmentId?: string | null
}

export type ReusableAutomationRun = AutomationRun & {
  terminalPaneKey: string
  terminalPtyId: string
}

export type AutomationSessionReuseStatus = {
  state: AgentStatusState
  agentType?: AgentType
  workingMode?: AgentWorkingMode
  mainAgent?: Pick<AgentMainAgentStatus, 'state'>
  claudeTaskWakeupPending?: string
  /** False when a non-done row is stale or restoredUnconfirmed so callers probe liveness instead of deadlocking. */
  freshNonDone?: boolean
}

export type AutomationSessionReuseCandidate<Session> =
  | { kind: 'reuse'; session: Session }
  | { kind: 'busy'; session: Session }
  | { kind: 'unreported'; session: Session }
  | { kind: 'none' }

/** Dispatch order is the order runs took their pane; a run never dispatched falls back to its start. */
export function automationRunRecency(run: AutomationRun): number {
  return run.dispatchedAt ?? run.startedAt ?? run.createdAt
}

export function findReusableAutomationRun<Session>(args: {
  automationId: string
  agentId: TuiAgent
  worktreeId: string
  target: AutomationSessionTarget
  currentRunId: string
  runs: readonly AutomationRun[]
  agentStatusForPane: (paneKey: string) => AutomationSessionReuseStatus | undefined
  /** The run's session while its pane still holds the run's own PTY; null otherwise. */
  liveSession: (run: ReusableAutomationRun) => Session | null
}): AutomationSessionReuseCandidate<Session> {
  const ownRuns = args.runs
    .filter((run) => run.id !== args.currentRunId && run.automationId === args.automationId)
    .sort((left, right) => automationRunRecency(right) - automationRunRecency(left))
  const seenPaneKeys = new Set<string>()
  for (const run of ownRuns) {
    // A pane belongs to its newest run: an older record of it is never a candidate.
    if (!run.terminalPaneKey || seenPaneKeys.has(run.terminalPaneKey)) {
      continue
    }
    seenPaneKeys.add(run.terminalPaneKey)
    if (
      !isReusableRun(run, args.worktreeId) ||
      (run.runContext &&
        (parseExecutionHostId(run.runContext.hostId)?.id !== args.target.hostId ||
          run.runContext.repoId !== args.target.repoId ||
          normalizeRuntimePathForComparison(run.runContext.path) !==
            normalizeRuntimePathForComparison(args.target.path)))
    ) {
      continue
    }
    const session = args.liveSession(run)
    if (!session) {
      continue
    }
    const status = args.agentStatusForPane(run.terminalPaneKey)
    if (
      status &&
      status.agentType &&
      status.agentType !== 'unknown' &&
      status.agentType !== args.agentId
    ) {
      continue
    }
    // Short-circuit on the newest live pane: never skip past a busy pane to reuse an older idle one.
    if (run.status === 'dispatched') {
      return { kind: 'busy', session }
    }
    if (!status) {
      return { kind: 'unreported', session }
    }
    if (status.state === 'done') {
      return { kind: 'reuse', session }
    }
    if (status.freshNonDone === false) {
      return { kind: 'unreported', session }
    }
    // A watch the last run left running holds no turn; its composer takes the next prompt.
    if (isLeadDoneUnderMonitoring(status)) {
      return { kind: 'reuse', session }
    }
    return { kind: 'busy', session }
  }
  return { kind: 'none' }
}

function isSignInBlockedRun(run: AutomationRun): boolean {
  // Sign-in blocks persist no errorCode; allow reuse once the user signs back in.
  return (
    run.status === 'dispatch_failed' &&
    !run.errorCode &&
    typeof run.error === 'string' &&
    automationRunBlockedPrompt(run.error) === 'sign-in-prompt'
  )
}

function isReusableRun(run: AutomationRun, worktreeId: string): run is ReusableAutomationRun {
  return (
    // Why the key: a run saved under the other drive-separator spelling is still this workspace's.
    !!run.workspaceId &&
    windowsDriveSeparatorKey(run.workspaceId) === windowsDriveSeparatorKey(worktreeId) &&
    (automationRunTurnEnded(run) || run.status === 'dispatched' || isSignInBlockedRun(run)) &&
    Boolean(run.terminalPaneKey) &&
    Boolean(run.terminalPtyId)
  )
}

import type { ExecutionHostId } from '../../execution-host/execution-host'
import { worktreeIdsEqual } from '../id'

export type WorktreeRemovalCaller = {
  kind: 'terminal' | 'session'
  address: string
  worktreeId: string
  executionHostId?: ExecutionHostId
}

export function worktreeRemovalCallerConflict(
  caller: WorktreeRemovalCaller,
  target: { id: string; path?: string; hostId?: ExecutionHostId | null }
) {
  if (
    !worktreeIdsEqual(caller.worktreeId, target.id) ||
    (caller.executionHostId && target.hostId && caller.executionHostId !== target.hostId)
  ) {
    return null
  }
  const terminal = caller.kind === 'terminal'
  const name = terminal ? 'terminal' : 'agent session'
  return {
    code: terminal ? 'caller_terminal_in_target_workspace' : 'caller_session_in_target_workspace',
    message: `orca worktree rm would stop the ${name} running it (${caller.address}): that ${name} belongs to the workspace being removed, ${target.path ?? target.id}. Nothing was removed.`,
    data: {
      ...(terminal ? { callerTerminal: caller.address } : { callerSession: caller.address }),
      worktreeId: target.id,
      nextSteps: [
        terminal
          ? 'Run the same command from a terminal in another workspace.'
          : 'Run the same command from another workspace.'
      ]
    }
  }
}

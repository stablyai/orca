import { TUI_AGENT_CONFIG } from '../agent-launch/catalog/tui-agent-config'

// Share refusal envelopes across runtime/CLI; retain call-site messages because older consumers may match published strings.

export type DispatchRefusalReceipt = {
  code: 'task_not_found' | 'task_not_startable' | 'inject_rejected'
  message: string
  data: Record<string, unknown> & { nextSteps: string[] }
}

export function taskNotFoundRefusal(
  message: string,
  detail: { taskId: string; runId?: string }
): DispatchRefusalReceipt {
  return {
    code: 'task_not_found',
    message,
    data: {
      ...detail,
      nextSteps: [
        'Run orca orchestration task-list --json in the bound Run to find the intended Task id.',
        'If the Task does not exist yet, create it with `orca orchestration task-create --spec <text> --json`.'
      ]
    }
  }
}

type TaskNotStartableDetail = {
  taskId: string
  status: string
  unmetDependencies: string[]
  /** A decision gate nobody answered yet; an older client ignores it. */
  pendingGateId?: string
  retryOf?: string
  /** Set when the Task's circuit breaker tripped; an older client ignores it. */
  failureCount?: number
}

export function taskNotStartableRefusal(
  message: string,
  detail: TaskNotStartableDetail
): DispatchRefusalReceipt {
  return {
    code: 'task_not_startable',
    message,
    data: { ...detail, nextSteps: taskNotStartableNextSteps(detail) }
  }
}

function taskNotStartableNextSteps(detail: TaskNotStartableDetail): string[] {
  // Answering a gate does not reopen a completed Task.
  if (detail.pendingGateId && detail.status !== 'completed') {
    return [
      `Decision gate ${detail.pendingGateId} holds this Task. Once it is decided, record the answer with \`orca orchestration gate-resolve --id ${detail.pendingGateId} --resolution <text>\` and start the Task again. Ask the user if the decision is theirs, and do not create a new Task to get around the gate.`
    ]
  }
  if (detail.retryOf && detail.failureCount !== undefined) {
    return [
      `Do not retry this Task or start a replacement for it: it failed ${detail.failureCount} times. Report the failure to the user.`,
      `Read what the last attempt showed with \`orca orchestration worker-read --dispatch ${detail.retryOf} --json\`. If its terminal is still open, it stays for the user until \`orca orchestration worker-release --dispatch ${detail.retryOf} --json\`.`
    ]
  }
  if (detail.retryOf) {
    return [
      `--retry-of must name the latest settled Dispatch (whose worker ended failed, stopped, or abandoned; a failed context-only Dispatch with no worker; or a remote attempt abandoned locally) of a failed, blocked, or (when retrying a local attempt) ready Task; run \`orca orchestration dispatch-show --task ${detail.taskId} --json\` and \`orca orchestration worker-show --dispatch ${detail.retryOf} --json\`.`
    ]
  }
  if (detail.unmetDependencies.length > 0) {
    return [
      `Dependencies ${detail.unmetDependencies.join(', ')} are not completed. Wait for running ones with \`orca orchestration check --wait --json\`; retry or unblock failed ones before dispatching again.`
    ]
  }
  if (detail.status === 'dispatched') {
    return [
      `The Task already has an active Dispatch; inspect it with \`orca orchestration dispatch-show --task ${detail.taskId} --json\`.`
    ]
  }
  return [
    `A ${detail.status} Task cannot be dispatched; create a new Task or use worker-start --retry-of for a failed attempt.`
  ]
}

// Derive from detection’s expectedProcess keys: a five-name example was mistaken for an allowlist (#15125).
// Launcher disablement does not gate detection; hand-started disabled agents still inject.
const RECOGNIZED_AGENT_PROCESS_NAMES = [
  ...new Set(Object.values(TUI_AGENT_CONFIG).map((config) => config.expectedProcess))
].sort()

function buildInjectRejectionMessage(terminal: string): string {
  return (
    `Cannot dispatch --inject to terminal ${terminal}: no recognized agent detected. ` +
    `Orca detects these agent CLIs (${RECOGNIZED_AGENT_PROCESS_NAMES.join(', ')}). ` +
    'Start one in the terminal, let it finish launching, then retry; ' +
    `or have Orca start one in its workspace: take worktreeId from orca terminal show --terminal ${terminal} --json, ` +
    'then run orca orchestration worker-start --task <task_id> --worktree id:<worktreeId> --agent <agent>.'
  )
}

export type InjectRejectionReason = 'no_agent_detected'

export function injectRejectedRefusal(
  terminal: string,
  reason: InjectRejectionReason
): DispatchRefusalReceipt {
  return {
    code: 'inject_rejected',
    message: buildInjectRejectionMessage(terminal),
    data: {
      terminal,
      reason,
      nextSteps: [
        'Start a recognized agent CLI in that terminal and wait for it to finish launching, or pick a terminal that already runs one.',
        `Or have Orca start one in that terminal's workspace: take worktreeId from orca terminal show --terminal ${terminal} --json, then run orca orchestration worker-start --task <task_id> --worktree id:<worktreeId> --agent <agent> --json. Otherwise tell the user.`
      ]
    }
  }
}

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
        'If the Task does not exist yet, create it with orca orchestration task-create --spec <text> --json.'
      ]
    }
  }
}

/** The one `--retry-of` precondition a start failed. */
export type RetryRefusal =
  | { failedCondition: 'circuit_broken'; failureCount: number }
  | { failedCondition: 'prior_dispatch_not_found' }
  | { failedCondition: 'prior_dispatch_other_task'; priorTaskId: string }
  | { failedCondition: 'not_latest_dispatch'; latestDispatchId: string | null }
  | { failedCondition: 'prior_on_other_server' }
  | {
      failedCondition: 'prior_not_settled'
      /** Null for a Dispatch with no supervised worker, which settles by its own status. */
      priorWorkerState: string | null
      priorDispatchStatus: string
    }
  | { failedCondition: 'task_status_not_retryable'; retryableStatuses: readonly string[] }

type TaskNotStartableBase = {
  taskId: string
  status: string
  unmetDependencies: string[]
}

export type TaskNotStartableDetail =
  | TaskNotStartableBase
  | (TaskNotStartableBase & { retryOf: string } & RetryRefusal)

export function taskNotStartableRefusal(
  message: string,
  detail: TaskNotStartableDetail
): DispatchRefusalReceipt {
  return {
    code: 'task_not_startable',
    message,
    data: {
      ...detail,
      nextSteps:
        'failedCondition' in detail
          ? retryRefusalNextSteps(detail)
          : taskNotStartableNextSteps(detail)
    }
  }
}

function taskNotStartableNextSteps(detail: TaskNotStartableBase): string[] {
  if (detail.unmetDependencies.length > 0) {
    return [
      `Dependencies ${detail.unmetDependencies.join(', ')} are not completed. Wait for running ones with orca orchestration check --wait --json; retry or unblock failed ones before dispatching again.`
    ]
  }
  if (detail.status === 'dispatched') {
    return [
      `The Task already has an active Dispatch; inspect it with orca orchestration dispatch-show --task ${detail.taskId} --json.`
    ]
  }
  return [
    `A ${detail.status} Task cannot be dispatched; create a new Task or use worker-start --retry-of for a failed attempt.`
  ]
}

function retryRefusalNextSteps(
  detail: TaskNotStartableBase & { retryOf: string } & RetryRefusal
): string[] {
  const { taskId, retryOf } = detail
  const listAttempts = `orca orchestration dispatch-show --task ${taskId} --json`
  switch (detail.failedCondition) {
    case 'circuit_broken':
      return [
        `Do not retry this Task or start a replacement for it: it failed ${detail.failureCount} times. Report the failure to the user.`,
        `Read what the last attempt showed with orca orchestration worker-read --dispatch ${retryOf} --json. If its terminal is still open, it stays for the user until orca orchestration worker-release --dispatch ${retryOf} --json.`
      ]
    case 'prior_dispatch_not_found':
      return [
        `Find Task ${taskId}'s latest attempt with ${listAttempts} and pass its id to --retry-of.`
      ]
    case 'prior_dispatch_other_task':
      return [
        `To retry that attempt, pass --task ${detail.priorTaskId}. To retry Task ${taskId}, find its latest attempt with ${listAttempts}.`
      ]
    case 'not_latest_dispatch':
      return detail.latestDispatchId
        ? [
            `Inspect the latest attempt with orca orchestration worker-show --dispatch ${detail.latestDispatchId} --json, and retry with --retry-of ${detail.latestDispatchId} once its worker has failed, stopped or been abandoned.`
          ]
        : [`Start Task ${taskId} without --retry-of.`]
    case 'prior_on_other_server':
      return [
        `See which server ran it with orca orchestration worker-show --dispatch ${retryOf} --json, then retry with --on <that server>, or omit --on and pass --worktree to retry it on this computer.`
      ]
    case 'prior_not_settled':
      if (detail.priorWorkerState === 'succeeded') {
        return [
          `To have that worker rework its result, send it a follow-up: orca orchestration send --to dispatch:${retryOf} --subject "<topic>" --body "<what to change>" --json.`
        ]
      }
      return detail.priorWorkerState === null
        ? [`Inspect it with ${listAttempts}.`]
        : [
            `Wait for its worker_done with orca orchestration check --wait --json, or end it with orca orchestration worker-stop --dispatch ${retryOf} --json, then retry.`
          ]
    case 'task_status_not_retryable':
      return detail.status === 'ready'
        ? [`Start Task ${taskId} without --retry-of.`]
        : taskNotStartableNextSteps(detail)
  }
}

// Derive from detection’s expectedProcess keys: a five-name example was mistaken for an allowlist (#15125).
// Launcher disablement does not gate detection; hand-started disabled agents still inject.
const RECOGNIZED_AGENT_PROCESS_NAMES = [
  ...new Set(Object.values(TUI_AGENT_CONFIG).map((config) => config.expectedProcess))
].sort()

export function buildInjectRejectionMessage(terminal: string): string {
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

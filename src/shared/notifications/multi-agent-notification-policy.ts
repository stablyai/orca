import {
  hasUnsettledOrchestrationDispatch,
  isRestoredLineage,
  type AgentStatusOrchestrationContext
} from '../agent-status/contracts/agent-status-types'
import { isAgentChildWork } from '../agent-status/child-work/agent-status-child-work-liveness'
import type { AgentChildWorkView } from '../agent-status/child-work/agent-status-child-work-view'
import type { AgentSubagentSnapshot } from '../agent-status/contracts/agent-status-subagent-snapshot'
import type { AgentSessionBackgroundTask } from '../agent-session/background-tasks/agent-session-background-task-wire'

export const MULTI_AGENT_NOTIFICATION_MODES = ['progress', 'final-completion'] as const
export type MultiAgentNotificationMode = (typeof MULTI_AGENT_NOTIFICATION_MODES)[number]

export const MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES = [
  'inherit',
  'progress',
  'final-completion'
] as const
export type MultiAgentNotificationModeOverride =
  (typeof MULTI_AGENT_NOTIFICATION_MODE_OVERRIDES)[number]

export const DEFAULT_MULTI_AGENT_NOTIFICATION_MODE: MultiAgentNotificationMode = 'progress'

export function isMultiAgentNotificationMode(value: unknown): value is MultiAgentNotificationMode {
  return value === 'progress' || value === 'final-completion'
}

export function isMultiAgentNotificationModeOverride(
  value: unknown
): value is MultiAgentNotificationModeOverride {
  return value === 'inherit' || isMultiAgentNotificationMode(value)
}

export function normalizeMultiAgentNotificationMode(value: unknown): MultiAgentNotificationMode {
  return isMultiAgentNotificationMode(value) ? value : DEFAULT_MULTI_AGENT_NOTIFICATION_MODE
}

export function normalizeMultiAgentNotificationModeOverride(
  value: unknown
): MultiAgentNotificationModeOverride {
  return isMultiAgentNotificationModeOverride(value) ? value : 'inherit'
}

/** Precedence: explicit per-group override > explicit per-bot override > global setting (default progress). */
export function resolveEffectiveMultiAgentNotificationMode(options: {
  globalMode?: unknown
  groupOverride?: unknown
  botOverride?: unknown
}): MultiAgentNotificationMode {
  if (isMultiAgentNotificationMode(options.groupOverride)) {
    return options.groupOverride
  }
  if (isMultiAgentNotificationMode(options.botOverride)) {
    return options.botOverride
  }
  return normalizeMultiAgentNotificationMode(options.globalMode)
}

type MultiAgentNotificationEventKind =
  | 'needs-user-input'
  | 'failure'
  | 'intermediate-subtask-turn'
  | 'inter-agent-reply'
  | 'final-completion'

export function classifyMultiAgentNotificationEvent(input: {
  isNeedsUserInput: boolean
  isFailure?: boolean
  isIntermediateSubtaskTurn?: boolean
  isInterAgentReply?: boolean
}): MultiAgentNotificationEventKind {
  if (input.isNeedsUserInput) {
    return 'needs-user-input'
  }
  if (input.isFailure) {
    return 'failure'
  }
  if (input.isIntermediateSubtaskTurn) {
    return 'intermediate-subtask-turn'
  }
  if (input.isInterAgentReply) {
    return 'inter-agent-reply'
  }
  return 'final-completion'
}

type MultiAgentNotificationDecisionInput = {
  mode: MultiAgentNotificationMode
  eventKind: MultiAgentNotificationEventKind
  hasActiveFollowUpWork: boolean
  completionKey?: string
  lastAnnouncedCompletionKey?: string | null
  cycleAlreadySettled?: boolean
}

type MultiAgentNotificationDecisionReason =
  | 'progress-mode'
  | 'needs-user-input'
  | 'turn-failure'
  | 'suppressed-active-work'
  | 'suppressed-intermediate-turn'
  | 'duplicate-final-completion'
  | 'final-completion'

export type MultiAgentNotificationDecision = {
  shouldNotify: boolean
  shouldMarkUnread: boolean
  reason: MultiAgentNotificationDecisionReason
}

/** Pure notification/unread gate for multi-agent discussions and subtasks. */
export function resolveMultiAgentNotificationDecision(
  input: MultiAgentNotificationDecisionInput
): MultiAgentNotificationDecision {
  if (input.eventKind === 'needs-user-input') {
    return { shouldNotify: true, shouldMarkUnread: true, reason: 'needs-user-input' }
  }
  if (input.eventKind === 'failure') {
    return { shouldNotify: true, shouldMarkUnread: true, reason: 'turn-failure' }
  }
  if (input.mode === 'progress') {
    return { shouldNotify: true, shouldMarkUnread: true, reason: 'progress-mode' }
  }
  if (input.hasActiveFollowUpWork) {
    return { shouldNotify: false, shouldMarkUnread: false, reason: 'suppressed-active-work' }
  }
  if (input.eventKind === 'intermediate-subtask-turn' || input.eventKind === 'inter-agent-reply') {
    return {
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'suppressed-intermediate-turn'
    }
  }
  if (
    input.cycleAlreadySettled === true ||
    (input.completionKey !== undefined && input.lastAnnouncedCompletionKey === input.completionKey)
  ) {
    return {
      shouldNotify: false,
      shouldMarkUnread: false,
      reason: 'duplicate-final-completion'
    }
  }
  return { shouldNotify: true, shouldMarkUnread: true, reason: 'final-completion' }
}

const ACTIVE_CHILD_STATES = new Set(['working', 'monitoring', 'waiting', 'blocked'])

function isAgentBackgroundTaskKind(kind: AgentSessionBackgroundTask['kind'] | undefined): boolean {
  return kind === 'agent' || kind === 'workflow'
}

export function hasActiveChildWork(
  children:
    | readonly (Pick<AgentChildWorkView, 'membership' | 'state'> &
        Partial<Pick<AgentChildWorkView, 'kind' | 'operation'>>)[]
    | undefined,
  subagents: readonly Pick<AgentSubagentSnapshot, 'state'>[] | undefined,
  backgroundTasks?:
    | readonly (Pick<AgentSessionBackgroundTask, 'state'> &
        Partial<Pick<AgentSessionBackgroundTask, 'kind'>>)[]
    | undefined
): boolean {
  if (
    children?.some(
      (child) =>
        child.membership === 'live' &&
        ACTIVE_CHILD_STATES.has(child.state) &&
        (child.kind === undefined ||
          isAgentChildWork({
            kind: child.kind,
            state: child.state,
            operation: child.operation
          }))
    )
  ) {
    return true
  }
  if (subagents?.some((subagent) => ACTIVE_CHILD_STATES.has(subagent.state))) {
    return true
  }
  return Boolean(
    backgroundTasks?.some(
      (task) =>
        isAgentBackgroundTaskKind(task.kind) &&
        (task.state === undefined || ACTIVE_CHILD_STATES.has(task.state))
    )
  )
}

export function hasActiveOrchestratedWorkersForParent(
  contexts: Readonly<Record<string, AgentStatusOrchestrationContext>> | undefined,
  parent: {
    paneKeys?: readonly string[]
    terminalHandles?: readonly string[]
  }
): boolean {
  if (!contexts) {
    return false
  }
  const paneKeys = parent.paneKeys?.length ? new Set(parent.paneKeys) : null
  const terminalHandles = parent.terminalHandles?.length ? new Set(parent.terminalHandles) : null
  if (!paneKeys && !terminalHandles) {
    return false
  }
  for (const [workerPaneKey, context] of Object.entries(contexts)) {
    if (
      isRestoredLineage(context) ||
      !hasUnsettledOrchestrationDispatch(context) ||
      paneKeys?.has(workerPaneKey)
    ) {
      continue
    }
    if (context.parentPaneKey && paneKeys?.has(context.parentPaneKey)) {
      return true
    }
    if (
      terminalHandles &&
      ((context.parentTerminalHandle && terminalHandles.has(context.parentTerminalHandle)) ||
        (context.coordinatorHandle && terminalHandles.has(context.coordinatorHandle)))
    ) {
      return true
    }
  }
  return false
}

type FinalCompletionScopeState<TDeferred> = {
  lastAnnouncedCompletionKey: string | null
  cycleSettled: boolean
  settledPersonSentAt: number | undefined
  deferred: TDeferred | undefined
}

type FinalCompletionCycleCheckOptions = {
  completionKey?: string
  personSentAt?: number
}

type FinalCompletionClaimOptions = {
  markCycleSettled?: boolean
  personSentAt?: number
}

type FinalCompletionLedger<TDeferred = unknown> = {
  noteActiveWork: (scopeKey: string) => void
  hasDeferred: (scopeKey: string) => boolean
  hasAnyDeferred: () => boolean
  listDeferredScopes: () => readonly string[]
  recordDeferredCompletion: (scopeKey: string, deferred: TDeferred) => void
  takeDeferredCompletion: (scopeKey: string) => TDeferred | undefined
  getLastAnnounced: (scopeKey: string) => string | null
  isCycleSettled: (scopeKey: string, options?: FinalCompletionCycleCheckOptions) => boolean
  claimFinalCompletion: (
    scopeKey: string,
    completionKey: string,
    options?: FinalCompletionClaimOptions
  ) => boolean
  clearScope: (scopeKey: string) => void
  clear: () => void
}

/** Tracks per-scope completion deduplication and deferred replies while multi-agent work runs. */
export function createFinalCompletionLedger<
  TDeferred = unknown
>(): FinalCompletionLedger<TDeferred> {
  const scopes = new Map<string, FinalCompletionScopeState<TDeferred>>()

  const ensureScope = (scopeKey: string): FinalCompletionScopeState<TDeferred> => {
    let entry = scopes.get(scopeKey)
    if (!entry) {
      entry = {
        lastAnnouncedCompletionKey: null,
        cycleSettled: false,
        settledPersonSentAt: undefined,
        deferred: undefined
      }
      scopes.set(scopeKey, entry)
    }
    return entry
  }

  const checkCycleSettled = (
    entry: FinalCompletionScopeState<TDeferred> | undefined,
    options?: FinalCompletionCycleCheckOptions
  ): boolean => {
    if (!entry) {
      return false
    }
    if (
      options?.completionKey !== undefined &&
      entry.lastAnnouncedCompletionKey === options.completionKey
    ) {
      return true
    }
    if (!entry.cycleSettled) {
      return false
    }
    if (
      options?.personSentAt !== undefined &&
      entry.settledPersonSentAt !== undefined &&
      options.personSentAt > entry.settledPersonSentAt
    ) {
      entry.cycleSettled = false
      entry.lastAnnouncedCompletionKey = null
      entry.settledPersonSentAt = undefined
      return false
    }
    return true
  }

  return {
    noteActiveWork(scopeKey) {
      const entry = ensureScope(scopeKey)
      entry.lastAnnouncedCompletionKey = null
      entry.cycleSettled = false
      entry.settledPersonSentAt = undefined
    },
    hasDeferred(scopeKey) {
      return scopes.get(scopeKey)?.deferred !== undefined
    },
    hasAnyDeferred() {
      for (const entry of scopes.values()) {
        if (entry.deferred !== undefined) {
          return true
        }
      }
      return false
    },
    listDeferredScopes() {
      const result: string[] = []
      for (const [scopeKey, entry] of scopes.entries()) {
        if (entry.deferred !== undefined) {
          result.push(scopeKey)
        }
      }
      return result
    },
    recordDeferredCompletion(scopeKey, deferred) {
      const entry = ensureScope(scopeKey)
      entry.deferred = deferred
    },
    takeDeferredCompletion(scopeKey) {
      const entry = scopes.get(scopeKey)
      if (!entry || entry.deferred === undefined) {
        return undefined
      }
      const deferred = entry.deferred
      entry.deferred = undefined
      return deferred
    },
    getLastAnnounced(scopeKey) {
      return scopes.get(scopeKey)?.lastAnnouncedCompletionKey ?? null
    },
    isCycleSettled(scopeKey, options) {
      return checkCycleSettled(scopes.get(scopeKey), options)
    },
    claimFinalCompletion(scopeKey, completionKey, options) {
      const entry = ensureScope(scopeKey)
      if (
        entry.lastAnnouncedCompletionKey === completionKey ||
        (options?.markCycleSettled &&
          checkCycleSettled(entry, { completionKey, personSentAt: options.personSentAt }))
      ) {
        return false
      }
      entry.lastAnnouncedCompletionKey = completionKey
      if (options?.markCycleSettled) {
        entry.cycleSettled = true
        entry.settledPersonSentAt = options.personSentAt
      }
      entry.deferred = undefined
      return true
    },
    clearScope(scopeKey) {
      scopes.delete(scopeKey)
    },
    clear() {
      scopes.clear()
    }
  }
}

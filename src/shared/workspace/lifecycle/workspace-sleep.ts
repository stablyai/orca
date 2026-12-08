import type { SleepingAgentSessionRecord } from '../../agent-session/lifecycle/agent-session-resume'
import type { ExecutionHostId } from '../../execution-host/execution-host'

export type SleepingAgentWakeRequest = {
  worktreeId: string
  paneKey?: string
  prepareOnly?: boolean
  requestId?: string
  /** Main's wake attempt id; the resumed agent launches under it so main knows its process. */
  launchToken?: string
}

/** A host that runs part of a workspace: this desktop's main, or a paired server. */
export type WorkspaceSleepHost = { kind: 'self' } | { kind: 'environment'; environmentId: string }

/** A workspace and the terminal/chat hosts resolved by its window. */
export type WorkspaceSleepTarget = {
  worktreeId: string
  terminalHost: WorkspaceSleepHost
  /** Every host whose chats this workspace may run; none for a directly dialed SSH place. */
  chatHosts: WorkspaceSleepHost[]
}

function sleepHostKey(host: WorkspaceSleepHost): string {
  return host.kind === 'self' ? 'self' : `env:${host.environmentId}`
}

/** Deduplication key matching a target's lifecycle queue (terminal host + worktreeId). */
export function workspaceSleepTargetKey(target: WorkspaceSleepTarget): string {
  return `${sleepHostKey(target.terminalHost)}|${target.worktreeId}`
}

/** Merges chat hosts from targets sharing a lifecycle queue without duplicates. */
export function mergeWorkspaceSleepChatHosts(
  existing: readonly WorkspaceSleepHost[],
  incoming: readonly WorkspaceSleepHost[]
): WorkspaceSleepHost[] {
  const merged = new Map<string, WorkspaceSleepHost>()
  for (const host of existing) {
    merged.set(sleepHostKey(host), host)
  }
  for (const host of incoming) {
    merged.set(sleepHostKey(host), host)
  }
  return [...merged.values()]
}

/** Combines targets sharing a lifecycle queue so same-queue targets never deadlock on batch barriers. */
export function mergeWorkspaceSleepTargets(
  targets: readonly WorkspaceSleepTarget[]
): WorkspaceSleepTarget[] {
  const byKey = new Map<string, WorkspaceSleepTarget>()
  for (const target of targets) {
    const key = workspaceSleepTargetKey(target)
    const existing = byKey.get(key)
    byKey.set(key, {
      ...(existing ?? target),
      chatHosts: mergeWorkspaceSleepChatHosts(existing?.chatHosts ?? [], target.chatHosts)
    })
  }
  return [...byKey.values()]
}

export type WorkspaceSleepRequest = {
  targets: WorkspaceSleepTarget[]
  /** A main-owned project move with a negotiated renderer persistence barrier. */
  projectMovePauseId?: string
  /** Only the user's Sleep hides its chats; a project move pauses through the same sleep. */
  markChatsAsleep?: boolean
}

export type WorkspaceChatStopReceipt = {
  executionHostId: ExecutionHostId
  stoppedSessionIds: string[]
}

export type WorkspaceSleepOutcome = {
  worktreeId: string
  /** Why the workspace was kept open: the terminal stop's error message. */
  failure?: string
  /** The terminals and chats slept, but the workspace's VM could not be suspended and still runs. */
  vmSuspendFailure?: string
  /** A host could not confirm a chat stopped; stopped terminals stay stopped. */
  chatFailed: boolean
  receipts: WorkspaceChatStopReceipt[]
}

/** Window notifications for main-owned sleep, regardless of requester. */
export type WorkspaceSleepNotice =
  | { worktreeId: string; phase: 'started'; projectMovePauseId?: string }
  | {
      worktreeId: string
      phase: 'ended'
      projectMovePauseId?: string
      /** The terminals main proved stopped, as the window's PTY ids; null when the stop failed. */
      stoppedPtyIds: string[] | null
      slept: boolean
      /** The agents main recorded for wake, which the window reads; null when another host keeps them. */
      records: SleepingAgentSessionRecord[] | null
    }
  /** A phone or CLI's sleep that did not fully succeed; the window shows its own Sleep's toast. */
  | { worktreeId: string; phase: 'failed'; outcome: WorkspaceSleepOutcome }

/** Main resumes pane-owned sleep captures and legacy running-agent captures; the window owns completed-agent hibernation. */
export function isWorkspaceSleepRecord(record: SleepingAgentSessionRecord): boolean {
  return (
    record.origin === 'worktree-sleep' &&
    (record.state !== 'done' || record.restoreOnTabOpenOnly === true)
  )
}

/** Whether phone open needs a window: only legacy originless running records cannot be resumed on tab open by main. */
export function hasWindowOnlyWakeRecord(
  records: Readonly<Record<string, SleepingAgentSessionRecord>> | undefined,
  worktreeId: string
): boolean {
  return phoneWakeReport(records, worktreeId, false) === 'unsupported-headless'
}

/** Main wakes running sleep captures and non-tab-open-only running records in panes it holds; done hibernations wait for their tab. A headless host only fails on unheld legacy originless running records. */
export function phoneWakeReport(
  records: Readonly<Record<string, SleepingAgentSessionRecord>> | undefined,
  worktreeId: string,
  hasWindow: boolean,
  mainHoldsPane: (paneKey: string) => boolean = () => false
): 'requested' | 'unsupported-headless' | 'not-applicable' {
  if (hasWindow) {
    return 'requested'
  }
  if (!records) {
    return 'not-applicable'
  }
  let mainResumes = false
  for (const key in records) {
    const record = records[key]
    if (!record || record.worktreeId !== worktreeId || record.state === 'done') {
      continue
    }
    if (record.origin === 'worktree-sleep') {
      mainResumes = true
    } else if (record.restoreOnTabOpenOnly !== true) {
      if (mainHoldsPane(record.paneKey)) {
        mainResumes = true
      } else if (record.origin === undefined) {
        return 'unsupported-headless'
      }
    }
  }
  return mainResumes ? 'requested' : 'not-applicable'
}

/** Refusal for an automatic spawn into a worktree whose terminals the host has put to sleep. */
export const WORKTREE_TERMINALS_SLEEPING_ERROR = 'worktree_terminals_sleeping'

export function isWorktreeTerminalsSleepingError(error: unknown): boolean {
  return error instanceof Error && error.message === WORKTREE_TERMINALS_SLEEPING_ERROR
}

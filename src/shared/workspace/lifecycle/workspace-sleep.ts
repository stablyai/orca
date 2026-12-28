import type { SleepingAgentSessionRecord } from '../../agent-session/lifecycle/agent-session-resume'
import { agentTurnEndedUncleanly } from '../../agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentSessionMovePauseRefusal } from '../../agent-session/lifecycle/stopping/agent-session-workspace-sleep'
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
export type WorkspaceSleepHost =
  /** `hostId` picks one of this computer's same-id copies (its own disk, or an SSH place it dials). */
  ({ kind: 'self'; hostId?: ExecutionHostId } | { kind: 'environment'; environmentId: string }) & {
    /** The checkout the user confirmed; its host refuses one created since at the same path. */
    instanceId?: string
  }

/** A host's refusal: its checkout is not the one the sleep names. */
export const WORKSPACE_REPLACED_ERROR = 'workspace_replaced'

/** A workspace and the terminal/chat hosts resolved by its window. */
export type WorkspaceSleepTarget = {
  worktreeId: string
  terminalHost: WorkspaceSleepHost
  /** The hosts of the same-id copies the user agreed to sleep too; all must stop their terminals. */
  twinTerminalHosts?: WorkspaceSleepHost[]
  /** Every host whose chats this workspace may run; none for a directly dialed SSH place. */
  chatHosts: WorkspaceSleepHost[]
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
  /** For a project move: the stopped ones whose agent nothing proved gone. */
  unprovenSessionIds?: string[]
}

export type WorkspaceSleepOutcome = {
  worktreeId: string
  /** Why the workspace was kept open: the terminal stop's error message. */
  failure?: string
  /** With `failure`, and several copies: the hosts whose terminals may still run. */
  unstoppedHosts?: WorkspaceSleepHost[]
  /** The terminals and chats slept, but the workspace's VM could not be suspended and still runs. */
  vmSuspendFailure?: string
  /** A host could not confirm a chat stopped; stopped terminals stay stopped. */
  chatFailed: boolean
  /** For a project move: why each chat it could not pause was refused. */
  chatMoveRefusals?: AgentSessionMovePauseRefusal[]
  receipts: WorkspaceChatStopReceipt[]
}

/** Window notifications for main-owned sleep, regardless of requester. */
export type WorkspaceSleepNotice =
  | { worktreeId: string; phase: 'started'; projectMovePauseId?: string }
  | {
      worktreeId: string
      phase: 'ended'
      projectMovePauseId?: string
      /** The terminals main proved stopped, as the window's PTY ids; null when unknown. */
      stoppedPtyIds: string[] | null
      /** On a failed sleep, the hosts that did prove all their terminals stopped. */
      stoppedHosts?: WorkspaceSleepHost[]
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

// A clean live turn is an idle anchor. Quit and interrupted work still need recovery.
export function activationTreatsNoteAsFinished(record: SleepingAgentSessionRecord): boolean {
  return (
    record.origin !== 'quit' &&
    !(record.origin === 'live' && agentTurnEndedUncleanly(record)) &&
    record.state === 'done'
  )
}

export function workspaceWakeOwner(
  record: SleepingAgentSessionRecord,
  mainHoldsPane: (paneKey: string) => boolean
): 'main' | 'window' | null {
  if (activationTreatsNoteAsFinished(record)) {
    return null
  }
  if (record.origin === 'worktree-sleep') {
    return 'main'
  }
  if (record.restoreOnTabOpenOnly) {
    return null
  }
  if (mainHoldsPane(record.paneKey)) {
    return 'main'
  }
  return record.origin === undefined ? 'window' : null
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
    if (!record || record.worktreeId !== worktreeId) {
      continue
    }
    const owner = workspaceWakeOwner(record, mainHoldsPane)
    if (owner === 'window') {
      return 'unsupported-headless'
    }
    mainResumes ||= owner === 'main'
  }
  return mainResumes ? 'requested' : 'not-applicable'
}

/** Refusal for an automatic spawn into a worktree whose terminals the host has put to sleep. */
export const WORKTREE_TERMINALS_SLEEPING_ERROR = 'worktree_terminals_sleeping'

export function isWorktreeTerminalsSleepingError(error: unknown): boolean {
  return error instanceof Error && error.message === WORKTREE_TERMINALS_SLEEPING_ERROR
}

import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { GitWorktreeInfo } from '../types'
import {
  ARCHIVE_HOOK_FAILED_REMOVAL_PREFIX,
  isArchiveHookRemovalError
} from './archive-hook-removal-gate'
import type { StructuredSessionTeardownRefusal } from './structured-session-teardown-refusal'

export function unregisteredFolderRefusal(worktreePath: string): Error {
  return new Error(
    `${worktreePath} is no longer a Git worktree, so its folder was left on disk. Remove the remaining folder yourself, then retry deletion to finish cleanup.`
  )
}

/** The folder at the path is not provably the accepted checkout; refuses further deletion. */
export class CheckoutIdentityRefusal extends Error {}

export function differentCheckoutAtPathError(worktreePath: string): Error {
  return new CheckoutIdentityRefusal(
    `A different checkout is now at ${worktreePath}; Orca left it in place. Delete it again to remove it.`
  )
}

export function unconfirmedCheckoutAtPathError(worktreePath: string): Error {
  return new CheckoutIdentityRefusal(
    `Orca cannot confirm the checkout at ${worktreePath}, so it left the folder in place. Inspect the folder before removing it.`
  )
}

export const PARTIAL_WORKTREE_REMOVAL_WARNING =
  'Orca moved this checkout aside and may already have deleted some files.'
export const LOCKED_WORKTREE_REMOVAL_PREFIX = 'Worktree is locked by Git.'
const GIT_WORKTREE_LOCK_MESSAGE = 'cannot remove a locked working tree'

export const UNSTOPPED_PTY_REMOVAL_PREFIX = 'Failed to physically stop every PTY for worktree:'

// Keep force hints and classifiers together so recommended actions remain visible (#11960).
// Name the non-destructive remedy first: force also skips the uncommitted-changes check (#16526).
export const WORKTREE_TEARDOWN_FORCE_HINT =
  "Close this worktree's terminals and agent sessions, then retry. Force delete (--force) removes it anyway and also discards uncommitted and untracked files and unpushed submodule work."

export type WorktreeForceDeleteReason =
  | 'dirty'
  | 'orphan-directory'
  | 'missing-registration'
  | 'unstopped-pty'
  | 'running-agent-session'
  | 'running-agent-session-live'
  | 'submodules'

// Only text after this boundary is Orca’s verdict; the worktree ID is a user-chosen path.
export const UNSTOPPED_PTY_DETAIL_SEPARATOR = ' — '

// Keep proven-live and unverifiable stops distinct in delete toasts. Both PTY and structured-session sweeps re-observe after stopping.
export const STILL_LIVE_DETAIL_PREFIX = 'still live:'

// Sweep timeouts need their own force matcher even without a per-PTY verdict (#11960).
export const WORKTREE_TEARDOWN_TIMEOUT_PREFIX = 'Timed out waiting for physical PTY teardown:'

// Removing a folder workspace purges its session, the only copy of its unsaved editor text.
export const UNSAVED_DRAFTS_REMOVAL_REFUSAL =
  'Unsaved editor changes. Save or close them in Orca, then delete again.'

// Older clients classify this prefix; newer ones take the session reason only from the refusal's data.
export const RUNNING_AGENT_SESSION_REMOVAL_PREFIX =
  'Refusing to remove worktree with running agent sessions:'

export function isUnstoppedPtyRemovalError(message: string): boolean {
  const error = worktreeRemovalDiagnostic(message)
  return (
    error.includes(UNSTOPPED_PTY_REMOVAL_PREFIX) || error.includes(WORKTREE_TEARDOWN_TIMEOUT_PREFIX)
  )
}

/** True only when verification positively observed the PTYs still running. */
export function isProvenLivePtyRemovalError(error: string): boolean {
  return (
    isUnstoppedPtyRemovalError(error) &&
    error.includes(`${UNSTOPPED_PTY_DETAIL_SEPARATOR}${STILL_LIVE_DETAIL_PREFIX}`)
  )
}

export const WORKTREE_PREFLIGHT_REFUSAL = 'worktree_preflight_refused'

/** Only a refusal before any checkout removal can rule out a lost recovery result. */
export class WorktreePreflightRefusal extends Error {
  readonly data = { kind: WORKTREE_PREFLIGHT_REFUSAL }
}

/** A lock confirmed before teardown. A later Git failure may have already stopped processes. */
export class PreflightWorktreeLockError extends WorktreePreflightRefusal {}

/** Refused because an older paired server lacks host-qualified removal for a same-path twin. */
export class PairedServerUpdateRequiredRemovalError extends Error {}

export function createLockedWorktreeRemovalError(lockReason?: string): Error {
  const reason = lockReason?.trim()
  return new Error(
    reason
      ? `${LOCKED_WORKTREE_REMOVAL_PREFIX} Lock reason: ${reason}. Run git worktree unlock <worktree-path> from its repository, then retry deletion.`
      : `${LOCKED_WORKTREE_REMOVAL_PREFIX} Run git worktree unlock <worktree-path> from its repository, then retry deletion.`
  )
}

export function assertWorktreeUnlockedForRemoval(
  worktree: Pick<GitWorktreeInfo, 'locked' | 'lockReason'> | undefined
): void {
  if (worktree?.locked) {
    throw createLockedWorktreeRemovalError(worktree.lockReason)
  }
}

export function isLockedWorktreeRemovalError(message: string): boolean {
  const error = worktreeRemovalDiagnostic(message)
  return error.includes(LOCKED_WORKTREE_REMOVAL_PREFIX) || error.includes(GIT_WORKTREE_LOCK_MESSAGE)
}

export function getLockedWorktreeRemovalReason(error: string): string | null {
  const prefixIndex = error.indexOf(`${LOCKED_WORKTREE_REMOVAL_PREFIX} Lock reason: `)
  if (prefixIndex === -1) {
    return null
  }
  const reasonStart = prefixIndex + `${LOCKED_WORKTREE_REMOVAL_PREFIX} Lock reason: `.length
  const recoverySuffix =
    '. Run git worktree unlock <worktree-path> from its repository, then retry deletion.'
  const suffixIndex = error.indexOf(recoverySuffix, reasonStart)
  const reason = error.slice(reasonStart, suffixIndex === -1 ? undefined : suffixIndex).trim()
  return reason || null
}

export const DIRTY_WORKTREE_REMOVAL_DETAIL = 'Worktree has uncommitted or untracked changes.'

// Name submodules in the dirty refusal before Git runs; retain the dirty sentence for older force classifiers.
export const SUBMODULE_DIRTY_REMOVAL_DETAIL =
  'Worktree has uncommitted or untracked changes, and it contains submodules.'

export const UNCHECKED_REMOVAL_PREFIX =
  'Orca could not check this workspace for uncommitted changes or submodules, so it deleted nothing.'

// Quotes Git's submodule rule because older clients offer Force Delete only for that text.
export const UNCHECKED_REMOVAL_REFUSAL = `${UNCHECKED_REMOVAL_PREFIX} Force deletes everything in its folder, including uncommitted changes and submodule work that was never pushed. If it has submodules, Git needs force too (working trees containing submodules cannot be moved or removed).`

export function isUncheckedWorktreeRemovalRefusal(message: string): boolean {
  return worktreeRemovalDiagnostic(message).includes(UNCHECKED_REMOVAL_PREFIX)
}

const UNINITIALIZED_SUBMODULE_FILE_PREFIX =
  'Git does not show files in a submodule folder that is not initialized, and deleting this workspace would lose them: '
// Quotes Git's submodule rule because older clients offer Force Delete only for that text.
const UNINITIALIZED_SUBMODULE_FILE_SUFFIX =
  '. Move them elsewhere, or force the delete to discard them with any other uncommitted changes (working trees containing submodules cannot be moved or removed).'

export function uninitializedSubmoduleFileRefusal(path: string): string {
  return `${UNINITIALIZED_SUBMODULE_FILE_PREFIX}${path}${UNINITIALIZED_SUBMODULE_FILE_SUFFIX}`
}

/** The path such a refusal names, or null for any other message. */
export function readUninitializedSubmoduleFile(message: string): string | null {
  const start = message.indexOf(UNINITIALIZED_SUBMODULE_FILE_PREFIX)
  const end = message.indexOf(UNINITIALIZED_SUBMODULE_FILE_SUFFIX, start)
  return start === -1 || end === -1
    ? null
    : message.slice(start + UNINITIALIZED_SUBMODULE_FILE_PREFIX.length, end)
}

// Hook output, status lines and paths can quote other refusals. Only the leading verdict selects recovery.
export function worktreeRemovalDiagnostic(message: string): string {
  if (message.startsWith(PARTIAL_WORKTREE_REMOVAL_WARNING)) {
    return PARTIAL_WORKTREE_REMOVAL_WARNING
  }
  if (message.startsWith(ARCHIVE_HOOK_FAILED_REMOVAL_PREFIX)) {
    return ARCHIVE_HOOK_FAILED_REMOVAL_PREFIX
  }
  if (
    message.startsWith(LOCKED_WORKTREE_REMOVAL_PREFIX) ||
    message.startsWith(`fatal: ${GIT_WORKTREE_LOCK_MESSAGE}`)
  ) {
    return LOCKED_WORKTREE_REMOVAL_PREFIX
  }
  if (message.startsWith(UNCHECKED_REMOVAL_PREFIX)) {
    return UNCHECKED_REMOVAL_REFUSAL
  }
  if (message.startsWith(DIRTY_WORKTREE_REMOVAL_DETAIL)) {
    return DIRTY_WORKTREE_REMOVAL_DETAIL
  }
  if (message.startsWith(UNINITIALIZED_SUBMODULE_FILE_PREFIX)) {
    return SUBMODULE_REMOVAL_REFUSAL
  }
  return message.startsWith(SUBMODULE_DIRTY_REMOVAL_DETAIL)
    ? SUBMODULE_DIRTY_REMOVAL_DETAIL
    : message
}

// Carries Git's own refusal text so every client version classifies it as the submodule Force Delete reason.
export const SUBMODULE_REMOVAL_REFUSAL =
  'This checkout contains submodule repositories, and Git refuses to remove it without force (working trees containing submodules cannot be moved or removed). Force also deletes anything in those submodules that was never pushed: commits, local branches and stashes.'

// Git refuses initialized submodules even when clean; force deletes their unpushed history too. English output lets clients classify older hosts.
export function isSubmoduleWorktreeRemovalRefusal(message: string): boolean {
  const error = worktreeRemovalDiagnostic(message)
  return (
    error.includes('working trees containing submodules cannot be moved or removed') ||
    error.includes(SUBMODULE_DIRTY_REMOVAL_DETAIL)
  )
}

const FORMATTED_DIRTY_WORKTREE_REMOVAL_PATTERN =
  /Failed to delete worktree at [^\n]*\.\s*(?:(?:[MADRCUT][ MADRCUT]| [MADRCUT]|\?\?)\s+\S)/

export function classifyWorktreeForceDeleteReason(
  message: string,
  force = false,
  allowUnverifiedPtyStop = false
): WorktreeForceDeleteReason | null {
  const error = worktreeRemovalDiagnostic(message)
  if (isLockedWorktreeRemovalError(error)) {
    // A Git lock may encode an external safety contract; require explicit unlock.
    return null
  }
  // Ordinary desktop delete already sets force for dirty files; only allowUnverifiedPtyStop waives stop proof, so classify first (#11960).
  if (isUnstoppedPtyRemovalError(error)) {
    return allowUnverifiedPtyStop ? null : 'unstopped-pty'
  }
  if (isSubmoduleWorktreeRemovalRefusal(error)) {
    return force && allowUnverifiedPtyStop ? null : 'submodules'
  }
  if (force) {
    return null
  }
  if (error.includes('Worktree is no longer registered with Git but its directory remains')) {
    return 'orphan-directory'
  }
  if (
    error.includes('Worktree is no longer registered with Git and its directory is already gone')
  ) {
    return 'missing-registration'
  }
  if (
    error.includes('Worktree has uncommitted or untracked changes') ||
    error.includes('contains modified or untracked files') ||
    FORMATTED_DIRTY_WORKTREE_REMOVAL_PATTERN.test(error)
  ) {
    return 'dirty'
  }
  return null
}

export type WorktreeRemovalFailureVerdict = {
  forceDeleteReason: WorktreeForceDeleteReason | null
  canWaiveArchiveHook: boolean
  locked: boolean
}

export function classifyWorktreeRemovalFailure(
  message: string,
  attempt: { force: boolean; allowUnverifiedPtyStop: boolean },
  sessionRefusal: StructuredSessionTeardownRefusal | null
): WorktreeRemovalFailureVerdict {
  const error = worktreeRemovalDiagnostic(message)
  // Proof, not text, selects the session reasons; the message may quote any marker.
  if (sessionRefusal) {
    const reason =
      sessionRefusal.observation === 'live' ? 'running-agent-session-live' : 'running-agent-session'
    // The same explicit waiver governs sessions; force alone only bypasses dirty-file refusal.
    return {
      forceDeleteReason: attempt.allowUnverifiedPtyStop ? null : reason,
      canWaiveArchiveHook: false,
      locked: false
    }
  }
  // The archive gate precedes every other built-in step, so its refusal is the whole diagnosis.
  if (isArchiveHookRemovalError(error)) {
    return { forceDeleteReason: null, canWaiveArchiveHook: true, locked: false }
  }
  return {
    forceDeleteReason: classifyWorktreeForceDeleteReason(
      error,
      attempt.force,
      attempt.allowUnverifiedPtyStop
    ),
    canWaiveArchiveHook: false,
    locked: isLockedWorktreeRemovalError(error)
  }
}

/** A stored session reason came from proof, so display code must not re-derive a cause from the text. */
export function isStructuredSessionForceDeleteReason(
  reason: WorktreeForceDeleteReason | null | undefined
): reason is 'running-agent-session' | 'running-agent-session-live' {
  return reason === 'running-agent-session' || reason === 'running-agent-session-live'
}

// The same repoId::path can exist on several hosts. Route destructive removals to the confirmed row’s required host, never the active workspace’s host (STA-4343).

/** Require an explicit host claim for destructive removal. null deliberately means the confirmed legacy row declares no host. */
export type WorktreeOnHost = {
  id: string
  executionHostId: ExecutionHostId | null
}

export type WorktreeRemovalTarget = WorktreeOnHost & {
  /** The checkout the person was shown; null when its host gave none. */
  checkoutId: string | null
}

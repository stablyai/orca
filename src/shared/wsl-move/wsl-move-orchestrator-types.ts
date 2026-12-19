/**
 * The general migration's orchestrator (D3a): per distro, when to start the move the driver runs,
 * and what the user is told while it cannot finish. It never boots a distro (A1): only a user
 * action that already woke it, or an explicit request, starts anything.
 */
import type { WslMoveBlocker } from './wsl-move-driver-types'

/** What woke the orchestrator for a distro. */
export type WslMoveOrchestratorTrigger =
  /** The distro's host connection reached ready (the user's Connect, or visible demand, C7). */
  | 'connect'
  /** The user opened a project of a distro that is already running. */
  | 'project-opened'
  /** App start, for a distro whose host is already ready. */
  | 'startup'
  /** Retry or Move from the distro's status line. */
  | 'user'
  /** A backoff retry or deferred re-check; runs only while the host stays ready. */
  | 'timer'

/**
 * A Remove of the distro's host (`removed`), or "Don't ask again" on the distro's move prompt
 * (`not-asked`). `released-here` is only read: "Use on this computer again" is retired.
 */
export type WslMoveOrchestratorDeclineCause = 'released-here' | 'removed' | 'not-asked'

/** Why the orchestrator stopped trying on its own; each needs the user. */
export type WslMoveOrchestratorParkReason =
  | 'export-incomplete'
  | 'manifest-too-large'
  | 'host-update-required'
  | 'attempts-exhausted'
  /** The user cancelled a move or chose "Not now"; it lapses after a week. */
  | 'not-now'
  /** The user declined the move (an earlier release here, a Remove, Don't ask again); only Retry undoes it. */
  | 'declined'
  /** The user's Remove of the host could not prove its server stopped (E11); nothing touches it. */
  | 'removal-pending'
  /** An earlier move never finished settling for a day; the waits stopped and need the user. */
  | 'stuck'
  /** An earlier move committed on the host; the next start, or the user's Move, finishes it here. */
  | 'finish-pending'
  /**
   * The host already lists a different project at a path this move carries (`conflictPath`). No
   * retry or new build fixes that; only the user's Check again tries once they removed one.
   */
  | 'path-conflict'

export type WslMoveOrchestratorState =
  /** Nothing of the distro left to move. */
  | { kind: 'idle' }
  /** Waiting for a trigger. */
  | { kind: 'pending' }
  /** "Finishing your move": the move waits on busy terminals, automations or dispatches. */
  /** `rechecks` counts timer re-checks; after the last one, only a user action or wake re-checks. */
  | { kind: 'deferred'; blockers: WslMoveBlocker[]; rechecks: number }
  /** Carries the `waits` and `retries` of the state it started from, so a failure to start counts on. */
  | { kind: 'moving'; waits?: number; retries?: number }
  /** The move may have reached the host; it resumes when the host answers. */
  | { kind: 'waiting-for-host'; migrationId: string }
  /** `waits`: uncounted checks so far (an earlier move still settling), for their cap. */
  /** `retries`: failures that paused nothing, which back off on their own and never park. */
  | { kind: 'backoff'; nextAttemptAt: number; reason: string; waits?: number; retries?: number }
  | {
      kind: 'parked'
      reason: WslMoveOrchestratorParkReason
      until?: number
      /** For `declined`: which choice of the user's declined it. */
      cause?: WslMoveOrchestratorDeclineCause
      /** Held because Orca set aside an unreadable record that may have held the user's decline. */
      stateLost?: true
      /** For `path-conflict`: the path the host already lists under another project. */
      conflictPath?: string
    }
  /**
   * `nextCheckAt` / `waits` while a newer preview waits on this move to finish settling:
   * new projects may be queued behind it, so the wait is re-checked and capped like a backoff.
   */
  | { kind: 'done'; migrationId: string; nextCheckAt?: number; waits?: number }
  /** R38: a finished move's distro is registered under neither its name nor its recorded GUID. */
  | { kind: 'distro-gone' }
  /**
   * R38: the distro's name is registered under a new GUID (replaced, or restored from a backup).
   * Only the user's Move or Remove settles it; nothing is restored and nothing starts on its own.
   * Older builds' `restore-offered` is read as this. `unreachable`: the user's Move could not
   * reach the host (the distro is stopped); Orca never starts it, so the user does. `error`: the
   * running distro's host would not connect, and why.
   */
  | {
      kind: 'distro-replaced'
      unreachable?: true
      error?: string
      /** The user's Move stopped before changing anything; the line says why. */
      failed?: WslMoveNewHostFailure
    }

export type WslMoveNewHostFailure = 'folders-unreadable' | 'registry-unreadable' | 'move-running'

export type WslMoveOrchestratorStateKind = WslMoveOrchestratorState['kind']

/** One distro's persisted record. */
export type WslMoveOrchestratorRecord = {
  distro: string
  state: WslMoveOrchestratorState
  /** Failed automatic attempts since the last success or user Retry. */
  attempts: number
  /** The build that counted `attempts`; a new build may try again. */
  appVersion: string
  updatedAt: number
  /**
   * The user's answer to the move prompt, kept through every later state (a host Remove, a
   * release, R38) so an automatic move never runs for a distro that answered. Only Retry clears it.
   * This build always writes the key (null: no answer); a missing key is a record from before it,
   * whose answer is read from its parked state.
   */
  answer?: WslMoveOrchestratorAnswer | null
  /** The user's Retry asked for this move; a later wake that resumes it still starts it as theirs. */
  userAsked?: true
  /** When the user's Retry asked; the ask lapses a week later and Stage 2's gate applies again. */
  userAskedAt?: number
  /**
   * R38: the user's Move found the replaced distro's host already holding the finished move's
   * projects, so its GUID counts as that move's distro from then on.
   */
  acceptedDistro?: { migrationId: string; distroGuid: string }
  /**
   * R38: moved projects the user's Move to a replaced distro's host could not re-take. They stay
   * journaled until the user removes them (no folder) or adds their folder on the host.
   */
  newDistroProjects?: { projects: WslMoveNewDistroProject[] }
  /**
   * R38: automations the user's Move to a replaced distro's host left off here when it dropped
   * their moves. They turn back on when the re-take really starts, or whenever the record stops
   * waiting for it: they ran here before the move, so they are never left off unseen.
   */
  retakeAutomations?: string[]
  /**
   * What Orca's own moves (Stage 2) did while the user was away, shown until they dismiss it,
   * whatever state the distro reaches since.
   */
  notice?: WslMoveOrchestratorNotice
  /**
   * The park the user was last told needs them, so one an older build stored is told of once on
   * load and not again after they dismiss it.
   */
  toldOf?: WslMoveOrchestratorParkReason
  /**
   * The skipped list the user was last shown by a notice: its repo ids (sorted, at most
   * WSL_MOVE_NOTICE_SKIPPED_MAX) and the count past them, so a list is told again only when a
   * repo is new to it.
   */
  toldSkipped?: { ids: string[]; more?: number }
}

export type WslMoveOrchestratorNotice =
  /**
   * It moved the distro's projects. `pending`: it may have reached the host; shown once committed.
   * `skipped`: repos it left on this computer because their folder is already a project on the
   * host or another moved project's (ids and reasons only, at most WSL_MOVE_NOTICE_SKIPPED_MAX);
   * `skippedMore` counts any past that.
   */
  | {
      kind: 'moved'
      migrationId: string
      pending?: true
      skipped?: WslMoveNoticeSkipped[]
      skippedMore?: number
    }
  /** It stopped for good and needs the user. */
  | { kind: 'needs-attention'; reason: WslMoveOrchestratorParkReason }
  /**
   * It found nothing it could move: every project left is a repo whose folder is already a project
   * on the host, or another's of this distro. Same shape as a moved notice's `skipped`.
   */
  | { kind: 'left-behind'; skipped: WslMoveNoticeSkipped[]; skippedMore?: number }

/** The most skipped repos a moved notice keeps; the rest are only counted. */
export const WSL_MOVE_NOTICE_SKIPPED_MAX = 20

/** A repo an automatic move left on this computer, and why (see wsl-move-host-path-conflicts). */
export type WslMoveNoticeSkipped = {
  id: string
  reason: 'host-path-conflict' | 'move-path-duplicate'
}

/** One moved project a replaced distro's host could not re-take. */
export type WslMoveNewDistroProject = {
  kind: 'repo' | 'folder'
  id: string
  name: string
  /** The Linux path the move journaled. */
  path: string
  /**
   * 'missing': no folder in the new distro. 'present': there, but not re-taken: no row here, or
   * its move had not finished.
   */
  folder: 'missing' | 'present'
  /** The user removed it from Orca's lists; a later Move to host keeps that. */
  removed?: true
  /** The user added its folder on the host; a later Move to host keeps that. */
  added?: true
}

/**
 * Add on host. `added`: the projects (`kind:id`) now on the host under the ids they moved with.
 * `onHostElsewhere`: the host already lists a project at that folder under another id.
 */
export type WslMoveAddOnHostResult =
  | { outcome: 'added'; added: string[]; onHostElsewhere: string[] }
  | {
      outcome: 'failed'
      reason: 'unavailable' | 'move-running' | 'host-unreachable' | 'host-outdated' | 'failed'
      detail?: string
    }

export type WslMoveOrchestratorAnswer =
  | { choice: 'not-now'; until: number }
  | { choice: 'not-asked' }

/** What the user asked of a distro's move from its status line or its move prompt. */
export type WslMoveOrchestratorUserAction =
  | 'retry'
  | 'not-now'
  | 'decline'
  /** Removes the projects a replaced distro lacked from Orca's lists. */
  | 'remove-not-found'
  /** The renderer added these present projects' folders on the host (`projects`: kind:id keys). */
  | 'added-on-host'
  /** The user dismissed the notice of a move Orca made on its own. */
  | 'notice-seen'

export const WSL_MOVE_ORCHESTRATOR_STATUS_CHANNEL = 'wslMoveOrchestrator:status'
/** Main asks the window for its slept-pane bindings before an automatic start. */
export const WSL_MOVE_ORCHESTRATOR_SLEPT_PANES_REQUEST_CHANNEL =
  'wslMoveOrchestrator:requestSleptPanes'

/**
 * The general migration's orchestrator: per distro, when to start the move the driver runs,
 * and what the user is told while it cannot finish. It never boots a distro: only a user
 * action that already woke it, or an explicit request, starts anything.
 */
import type { WslMoveBlocker } from './wsl-move-driver-types'

/** What woke the orchestrator for a distro. */
export type WslMoveOrchestratorTrigger =
  /** The distro's host connection reached ready (the user's Connect, or visible demand). */
  | 'connect'
  /** The user opened a project of a distro that is already running. */
  | 'project-opened'
  /** The window showed such a project again without the user opening it (app start, a reload). */
  | 'project-restored'
  /** Orca's own check of every distro, at launch or when WSL hosts are turned on. */
  | 'launch-check'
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
  /** The user's Remove of the host could not prove its server stopped; nothing touches it. */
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

/** Tabs of the terminals that stopped the last try, for the user only. Any later step drops them. */
export type WslMoveOpenTerminals = string[]

export const WSL_MOVE_OPEN_TERMINALS_MAX = 20
export const WSL_MOVE_OPEN_TERMINAL_NAME_MAX = 200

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
  /** `error`: why the host would not connect. `detail`: the refusal's own, which says what the user can do. */
  | {
      kind: 'backoff'
      nextAttemptAt: number
      reason: string
      waits?: number
      retries?: number
      error?: string
      detail?: string
      openTerminals?: WslMoveOpenTerminals
      openTerminalsMore?: number
      /** The host could not be set up; the wait ends once it is up. */
      hostSetup?: true
    }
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
      /** For `attempts-exhausted`. */
      openTerminals?: WslMoveOpenTerminals
      openTerminalsMore?: number
    }
  /**
   * `nextCheckAt` / `waits` while a newer preview waits on this move to finish settling:
   * new projects may be queued behind it, so the wait is re-checked and capped like a backoff.
   */
  | { kind: 'done'; migrationId: string; nextCheckAt?: number; waits?: number }
  /** A finished move's distro is registered under neither its name nor its recorded GUID. */
  | { kind: 'distro-gone' }
  /**
   * The distro's name is registered under a new GUID (replaced, or restored from a backup).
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

export type WslMoveNewHostFailure =
  | 'folders-unreadable'
  | 'registry-unreadable'
  | 'move-running'
  | 'window-not-saved'

export type WslMoveOrchestratorStateKind = WslMoveOrchestratorState['kind']

/** One distro's persisted record. */
export type WslMoveOrchestratorRecord = {
  distro: string
  state: WslMoveOrchestratorState
  /** Failed automatic attempts since the last success or user Retry. */
  attempts: number
  /**
   * The one more try of a distro given up (`attempts-exhausted`) is used, or never due: this build
   * gave it up. Missing on such a park: an older build's. A finished move or Retry clears it.
   * `cut-off`: Orca ended or the host was lost during it, so what it left is settled but no new
   * move starts.
   */
  oneMoreTryUsed?: true | 'cut-off'
  /**
   * Orca's own move that lost its host after pausing terminals: a failed try once the host says it
   * committed nothing, whatever states lay between.
   */
  lostMove?: string
  /** Failures that paused nothing since the last finished move, whatever states lay between. */
  /**
   * `hostSetup`: every one of them was a host that could not be set up. `checks`: none was the start
   * of a move. `passed`: what got through for everything left; a count is also zero for less.
   */
  failing?: {
    tries: number
    since: number
    last: number
    hostSetup?: true
    checks?: true
    passed?: 'check' | 'move'
  }
  /** The build that counted `attempts`; a new build may try again. */
  appVersion: string
  updatedAt: number
  /**
   * The user's answer to the move prompt, kept through every later state (a host Remove, a
   * release, a replaced distro) so an automatic move never runs for a distro that answered. Only
   * Retry clears it. This build always writes the key (null: no answer); a missing key is a record
   * from before it, whose answer is read from its parked state.
   */
  answer?: WslMoveOrchestratorAnswer | null
  /** The user's Retry asked for this move; a later wake that resumes it still starts it as theirs. */
  userAsked?: true
  /** When the user's Retry asked; the ask lapses a week later and Stage 2's gate applies again. */
  userAskedAt?: number
  /**
   * The user's Move found the replaced distro's host already holding the finished move's
   * projects, so its GUID counts as that move's distro from then on.
   */
  acceptedDistro?: { migrationId: string; distroGuid: string }
  /**
   * Moved projects the user's Move to a replaced distro's host could not re-take. They stay
   * journaled until the user removes them (no folder) or adds their folder on the host.
   */
  newDistroProjects?: { projects: WslMoveNewDistroProject[] }
  /**
   * Automations the user's Move to a replaced distro's host left off here when it dropped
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
   * Moved workspaces the host doesn't show, as Git no longer lists them though their folders are
   * there; shown until dismissed, after the user's own moves too. `more` counts past the names.
   */
  unlistedWorkspaces?: { names: string[]; more?: number }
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
   * `skipped`: projects it left on this computer (ids and reasons only, at most
   * WSL_MOVE_NOTICE_SKIPPED_MAX);
   * `skippedMore` counts any past that. `later`: how many the next move takes.
   * `byUser`: their Retry moved them; kept only while projects are left.
   */
  | {
      kind: 'moved'
      migrationId: string
      pending?: true
      later?: number
      byUser?: true
      skipped?: WslMoveNoticeSkipped[]
      skippedMore?: number
    }
  /** It stopped for good and needs the user. */
  | { kind: 'needs-attention'; reason: WslMoveOrchestratorParkReason }
  /**
   * It found nothing it could move: every project left has a reason to stay. Same shape as a
   * moved notice's `skipped`.
   */
  | { kind: 'left-behind'; skipped: WslMoveNoticeSkipped[]; skippedMore?: number }

/** The most skipped repos a moved notice keeps; the rest are only counted. */
export const WSL_MOVE_NOTICE_SKIPPED_MAX = 20

/** Why a project stays that the user hears of once: a path conflict, or saved state that can't move. */
export const WSL_MOVE_NOTICE_SKIPPED_REASONS = [
  'host-path-conflict',
  'move-path-duplicate',
  'saved-state-blocked',
  'shared-automation-blocked',
  'saved-state-clash'
] as const

/** A project an automatic move left on this computer, and why. */
export type WslMoveNoticeSkipped = {
  id: string
  /** Absent for a repo, as older builds wrote it. */
  kind?: 'folder'
  reason: (typeof WSL_MOVE_NOTICE_SKIPPED_REASONS)[number]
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

export type WslMoveOrchestratorAnswer =
  | { choice: 'not-now'; until: number }
  | { choice: 'not-asked' }

/** What the user asked of a distro's move from its status line or its move prompt. */
export type WslMoveOrchestratorUserAction =
  | 'retry'
  /** The user took the offer to move to a replaced distro's host; `retry` never does. */
  | 'move-to-new-host'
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

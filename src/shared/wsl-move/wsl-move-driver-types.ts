/**
 * The IPC contract of a "move projects to the WSL host" run, for the move dialog. Main runs
 * the move; the renderer previews it, starts it, may cancel it before the switch, and follows its
 * progress. Every call refuses with `wsl_move_unavailable` while the internal WSL hosts gate is off.
 */
import type { WslHostFailureReason } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type { WslMoveBrowserCookieFreshPartitionReason } from './wsl-move-browser-cookie-copy'
import type {
  WslMoveCutoverPhase,
  WslMoveFocusBeforePause,
  WslMoveInitiator
} from './wsl-move-cutover'
import type { WslMoveConnectWait, WslMoveHostDrop } from './wsl-move-host-drop'
import type { WslMappedDrive } from './wsl-mapped-drive-paths'
import type { WslMoveOutsideFolders } from './wsl-move-repo-folders'
import type { WslMoveExportReason } from './wsl-move-export-reason'
import type { WslMoveOtherDaemon } from './wsl-move-other-daemon'
import type { WslMoveMissingWorkspaceReason, WslMovePauseReason } from './wsl-move-pause-reason'
import type { WslMoveLiveTerminalKind } from './wsl-move-live-terminal'
import type { WslMoveTerminalStopCause } from './wsl-move-terminal-stop-cause'
import type {
  WslMovePathConflictWith,
  WslMoveUnverifiableReason
} from './wsl-move-unverifiable-reason'

/** Which projects of a distro to move; omitted ids mean every project in the distro. */
export type WslMoveRequest = {
  distro: string
  repoIds?: string[]
  folderWorkspaceIds?: string[]
  /** The window's bindings of panes with no live terminal: main retires a slept pane's on Sleep. */
  sleptPanes?: { paneKey: string; sessionId: string }[]
  /** At start: the preview's `mappedDrives`; main refuses if the drives map elsewhere now. */
  mappedDrives?: WslMappedDrive[]
  /** At start: what the preview showed moving; any of it the start leaves is reported. */
  previewMoving?: { repoIds: string[]; folderWorkspaceIds: string[] }
}

export type WslMoveRowRef = { kind: 'repo' | 'folder'; id: string }

/** A project a whole-distro start left, because its drive letter now points elsewhere. */
export type WslMoveDroppedProject = WslMoveRowRef & { name: string }

export type WslMoveBlockerKind =
  | 'agent-working'
  | 'process-running'
  | 'agent-not-resumable'
  | 'unverifiable'
  | 'automation-running'
  | 'dispatch-running'
  | 'scrollback-too-large'

export type WslMoveBlockerAction = 'wait' | 'end' | 'skip-project' | 'clear-scrollback'

/** Stands in for the chats when Orca could not read any of them, so it names none to open. */
export const WSL_MOVE_UNREAD_CHATS_ID = 'native-chats'

export type WslMoveBlockingChat = { sessionId: string; workspaceId: string; title: string | null }

/** One reason the move cannot start now, with the ids it names (pane keys, run or dispatch ids). */
export type WslMoveBlocker = {
  kind: WslMoveBlockerKind
  ids: string[]
  actions: WslMoveBlockerAction[]
  /** Set when the ids are native chats. A field, not a kind: an older Orca reads the saved list. */
  chats?: WslMoveBlockingChat[]
  /** The `ids` of `agent-working` whose agent waits for the user; the rest work. */
  waitingIds?: string[]
  /** Why `ids` of `unverifiable` couldn't be checked, or what `process-running` ones run if known. */
  causes?: Record<string, WslMoveUnverifiableReason>
}

export type WslMoveRefusalCode =
  /** The internal WSL hosts gate is off. */
  | 'wsl_move_unavailable'
  /** This app is already moving projects into the distro. */
  | 'wsl_move_already_running'
  /** A moved project of the distro is coming back to this computer; no move starts until it has. */
  | 'wsl_move_undo_running'
  /** An earlier move of the distro has not finished; it resumes or resets first. */
  | 'wsl_move_already_in_flight'
  /** Every selected project is already on the host. */
  | 'wsl_move_nothing_new'
  /** Another distro now has the name: only the user's Move to host goes on there. */
  | 'wsl_move_distro_replaced'
  /** Orca could not read whether it is still the same distro. */
  | 'wsl_move_distro_unverified'
  /** The distro has no connected WSL host. */
  | 'wsl_move_host_unavailable'
  /**
   * The host's server cannot take this move: it runs an older Orca and must update first, or
   * (a `detail`) it runs this version but something other than the WSL host may have started it.
   */
  | 'wsl_move_host_update_required'
  /** Terminals, automations or dispatches in scope must finish first: see `blockers`. */
  | 'wsl_move_terminals_blocked'
  /** Saved state the move cannot carry yet: see `reasons`. Nothing is dropped to make progress. */
  | 'wsl_move_export_incomplete'
  /** Too much saved state for one move; `message` says what to do. */
  | 'wsl_move_manifest_too_large'
  /** Pausing the terminals failed; `detail` names the step. */
  | 'wsl_move_pause_failed'
  /** A project in scope changed while it was paused; nothing moved. */
  | 'wsl_move_scope_changed'
  | 'wsl_move_cancelled'
  /**
   * An earlier move of the distro, interrupted after the host committed it, was finished first.
   * Reload the window as for `reloadRequired`, then start again.
   */
  | 'wsl_move_finished_earlier_move'

export type WslMovePreview =
  | {
      outcome: 'ready'
      distro: string
      repoIds: string[]
      folderWorkspaceIds: string[]
      /** Moved earlier and changed since by an older build: listed, not moved again. */
      changed: WslMoveRowRef[]
      /** On the host already with no move to show for it. */
      heldByHost: WslMoveRowRef[]
      /** Projects that touch the distro but cannot move, with the reason. */
      refused: WslMoveRefusedProject[]
      /** Too much for one move with the others: a later move takes them. */
      later?: WslMoveRowRef[]
      /** Empty when the move can start now. */
      blockers: WslMoveBlocker[]
      usableUntilRestart?: true
      /** Set when the host's browser would start signed out; listed, never a blocker. */
      browserLoginsNotCarried?: WslMoveBrowserCookieFreshPartitionReason
      /** A phone reaches this computer through another one, which won't show it the host. */
      relayedPhonesLoseProjects?: true
      /** Drive letters mapped into the distro that this preview read; the start sends them back. */
      mappedDrives?: WslMappedDrive[]
      /** What the move would carry, counted from the export the move itself sends. */
      counts?: WslMoveScopeCounts
    }
  | WslMoveRefusal

/** What fills most of a manifest; telemetry sends these as they are. */
export const WSL_MOVE_MANIFEST_PART_VALUES = [
  'run_history',
  'workspace_details',
  'tabs',
  'other'
] as const
export type WslMoveManifestPart = (typeof WSL_MOVE_MANIFEST_PART_VALUES)[number]
/** `projects` absent: the automation run history alone is too large. */
export type WslMoveTooLargeSize = { bytes: number; limitBytes: number; projects?: number }

/** What changed while the projects were paused; telemetry sends these as they are. */
export const WSL_MOVE_CHANGED_PART_VALUES = [
  'automations',
  'tabs',
  'workspace_details',
  'sidebar',
  'other'
] as const
export type WslMoveChangedPart = (typeof WSL_MOVE_CHANGED_PART_VALUES)[number]

export type WslMoveScopeCounts = { workspaces: number; terminals: number; chats: number }

export type WslMoveRefusal = {
  outcome: 'refused'
  code: WslMoveRefusalCode
  /** User-facing, for `connect_failed`. */
  message?: string
  blockers?: WslMoveBlocker[]
  /** With `blockers`: they brought offline projects back for this run, as Orca won't try the move itself. */
  usableUntilRestart?: true
  /** With `wsl_move_manifest_too_large`; telemetry sends only this. */
  largestPart?: WslMoveManifestPart
  tooLarge?: WslMoveTooLargeSize
  /** With `wsl_move_scope_changed` after the pause, for telemetry. */
  changedPart?: WslMoveChangedPart
  /** User-facing, for `wsl_move_export_incomplete`, and the workspaces `wsl_move_pause_failed` left awake. */
  reasons?: string[]
  detail?: string
  /** With `wsl_move_export_incomplete`, for telemetry: `reasons` name tabs and paths. */
  exportReason?: WslMoveExportReason
  /**
   * With `wsl_move_export_incomplete`: the caught failure's code, or the code-shaped word its text
   * starts with. Telemetry sends only the fixed reason it maps to.
   */
  errorCode?: string
  /** With `wsl_move_host_unavailable`, for telemetry. */
  hostFailure?: WslHostFailureReason
  /** With `wsl_move_pause_failed`, for telemetry; absent when no fixed code fits. */
  pauseReason?: WslMovePauseReason
  /** With the pause reason `terminals_live`, for telemetry. */
  liveTerminal?: WslMoveLiveTerminalKind
  /** With the pause reason `terminal_stop`, for telemetry. */
  terminalStopCause?: WslMoveTerminalStopCause
  /** With the pause reason `workspace_not_found`, for telemetry. */
  missingWorkspaceReason?: WslMoveMissingWorkspaceReason
  /** With `wsl_move_pause_failed`: the tabs of the terminals in the way, for the user only. */
  terminalNames?: string[]
  /** With `wsl_move_pause_failed`: the second window that could not pause, for the user only. */
  windowTitle?: string
  /** With `exit_other_daemon`. */
  otherDaemon?: WslMoveOtherDaemon
  /** With `wsl_move_cancelled`: the move had already paused the projects' terminals. */
  afterPause?: true
  /** With `wsl_move_nothing_new`, or when no project of the distro exports: which stay, and why. */
  refused?: WslMoveRefusedProject[]
  /** With `wsl_move_nothing_new`: as for the preview. */
  heldByHost?: WslMoveRowRef[]
}

export type WslMoveResult =
  | {
      outcome: 'moved'
      migrationId: string
      phase: WslMoveCutoverPhase
      /**
       * This desktop's stores were rewritten under the open window: reload it through the
       * restart-preparation path (`requestLazyChunkRecoveryReload`), never a bare reload, so
       * unsaved editors are backed up and the session checkpoint lands first.
       */
      reloadRequired: true
      /**
       * Automations the host has not turned back on yet; Orca retries until it confirms. The
       * dialog must say they are off on the host for now, never hide it.
       */
      automationsPending?: string[]
      /** Set by the browser-login copy when the host's browser starts signed out. */
      browserLoginsNotCopiedReason?: string
      /** Previewed projects this start left: their drive letter points elsewhere now. */
      droppedForMappedDrives?: WslMoveDroppedProject[]
      /** Projects that touch the distro but this move left on this computer, with the reason. */
      refused?: WslMoveRefusedProject[]
      heldByHost?: WslMoveRowRef[]
      /** As for the preview. */
      later?: WslMoveRowRef[]
    }
  | WslMoveRefusal
  | {
      /** The move stopped and was put back: nothing moved, the projects are usable here again. */
      outcome: 'reset'
      migrationId: string
      detail: string
      /** The failure's own code, or its error class. */
      errorCode?: string
      /** The code the host sent with its error, for telemetry. */
      hostErrorCode?: string
      /** Why the host dropped the call that failed, for telemetry. */
      hostDrop?: WslMoveHostDrop
      connectWait?: WslMoveConnectWait
    }
  | {
      /** It may have reached the host; the projects stay read-only until the host answers. */
      outcome: 'waiting-for-host'
      migrationId: string
      detail: string
      errorCode?: string
      /** The code the host sent with its error, for telemetry. */
      hostErrorCode?: string
      /** Why the host dropped the call that failed, for telemetry. */
      hostDrop?: WslMoveHostDrop
      connectWait?: WslMoveConnectWait
      /** As for `moved`: what this move left on this computer. */
      refused?: WslMoveRefusedProject[]
      heldByHost?: WslMoveRowRef[]
      /** As for the preview. */
      later?: WslMoveRowRef[]
    }

/** A project that touches the distro but a move leaves on this computer, with the reason. */
export type WslMoveRefusedProject = {
  kind: 'repo' | 'folder-workspace'
  id: string
  reason: string
  /** User-facing: which saved state can't move. */
  details?: string[]
  /** With `mixed-locations`: the folders that keep it here. */
  outsideFolders?: WslMoveOutsideFolders
  /** Its folder as the host names it, set where the host can hold a project of its own there. */
  hostPath?: string
  /** With `host-path-conflict`, for telemetry. */
  conflictWith?: WslMovePathConflictWith
  /** With `outside-workspace-tabs`: the workspace folders whose tabs keep it here. */
  outsideWorkspaces?: string[]
}

/** The dialog's stepper; `phase` is the journal's, once the move has one. */
export type WslMoveProgressStep =
  | 'preparing'
  | 'pausing-terminals'
  | 'copying'
  | 'switching'
  | 'finishing'
  | 'done'

export type WslMoveProgressEvent = {
  distro: string
  step: WslMoveProgressStep
  migrationId?: string
  phase?: WslMoveCutoverPhase
  /** While copying: bytes sent of the total. */
  bytesSent?: number
  bytesTotal?: number
  /**
   * The run ended without committing (refused, reset, waiting): how, so a window that only followed
   * its progress (it reloaded mid-move, or the move started elsewhere) can show the result too.
   */
  result?: WslMoveResult
  /**
   * With a refused or reset `result` of a run that paused: the window focus its pause cleared,
   * for the window to give back while nothing else is selected.
   */
  focusBeforePause?: WslMoveFocusBeforePause
  /** `auto`: Orca's own move (Stage 2), which never opens the move dialog. */
  initiator?: WslMoveInitiator
}

/** A committed move whose host steps are not all confirmed yet, for the sidebar/settings notice. */
export type WslMoveUnfinished = {
  migrationId: string
  distro: string
  automationsPending: string[]
}

export const WSL_MOVE_PROGRESS_CHANNEL = 'wslMove:progress'

/** The `detail` of a refusal because Windows did not say where a project's mapped drive points. */
export const WSL_MOVE_MAPPED_DRIVE_UNVERIFIABLE_DETAIL = 'mapped-drive-unverifiable'

/**
 * The `detail` of a `wsl_move_host_update_required` whose host row offers Restart as WSL host: its
 * server was started some other way, usually by an SSH host pointed at the distro.
 */
export const WSL_MOVE_HOST_NOT_WSL_LAUNCHED_DETAIL = 'host-not-started-as-wsl-host'

/** As above, but a WSL host started that server without this distro's registry id. */
export const WSL_MOVE_HOST_DISTRO_ID_UNPROVEN_DETAIL = 'host-distro-id-unproven'

/**
 * The `detail` of a `wsl_move_host_update_required` whose server waits on no update and offers no
 * restart: why it lacks the capability is unproven, and updating cannot help.
 */
export const WSL_MOVE_HOST_LAUNCH_UNPROVEN_DETAIL = 'host-launch-unproven'

/** `wsl_move_pause_failed`'s `detail` for a terminal that started after the pause was proven. */
export const WSL_MOVE_TERMINALS_STARTED_DETAIL = 'terminals-started-after-pause'

/** `wsl_move_pause_failed`'s `detail` for a run that threw after its pause: nothing proves it undone. */
export const WSL_MOVE_THREW_AFTER_PAUSE = 'threw-after-pause'

/** The `detail` of an earlier move committed on the host whose desktop half waits for a restart. */
export const WSL_MOVE_FINISH_PENDING_DETAIL = 'finish-pending'

/** The `detail` of a `wsl_move_scope_changed` for the user's text that no save keeps. */
export const WSL_MOVE_TEXT_NOT_KEPT_DETAIL = 'unsaved-text-not-kept'

/** The `detail` of a refusal because an earlier move waits for unsaved text, named in `reasons`. */
export const WSL_MOVE_EARLIER_MOVE_WAITS_DETAIL = 'earlier-move-waits-for-text'

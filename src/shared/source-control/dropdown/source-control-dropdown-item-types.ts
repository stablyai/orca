// Keep row types independent so consumers do not import the full resolver state machine.

import type {
  SourceControlPrimaryActionDecisionInputs,
  SourceControlPrimaryActionKind
} from '../decisions/source-control-primary-action-decision-types'
import type { GitConflictOperation } from '../../git/status/git-status-types'

export type DropdownActionInputs = SourceControlPrimaryActionDecisionInputs & {
  conflictOperation?: GitConflictOperation
  isPullRequestOperationActive?: boolean
  rebaseBaseRef?: string | null
  // Commits behind rebaseBaseRef; null when the compare row measures a different ref.
  rebaseBehindCount?: number | null
  // Tracked changes without rebase.autoStash: Git would refuse the rebase.
  rebaseBlockedByDirtyTree?: boolean
  // The paused rebase's stop has been read and Git can continue it.
  rebaseContinueReady?: boolean
  primaryActionKind?: SourceControlPrimaryActionKind
  // The primary Push face is Force Push, so its menu row is the one to hide.
  primaryRequiresForceWithLease?: boolean
}

export type DropdownActionKind =
  | 'commit'
  | 'commit_push'
  | 'commit_sync'
  | 'abort_merge'
  | 'abort_rebase'
  | 'continue_rebase'
  | 'create_pr'
  | 'push_create_pr'
  | 'push'
  | 'force_push'
  | 'pull'
  | 'fast_forward'
  | 'sync'
  | 'rebase_base'
  | 'fetch'
  | 'publish'

export type DropdownItem = {
  kind: DropdownActionKind
  label: string
  title: string
  disabled: boolean
  hint?: string
  // Short right-aligned state; `title` keeps the full sentence for screen readers.
  status?: string
  statusTone?: 'active' | 'warning'
  // Nothing to do right now, but still clickable (counts can be stale until a fetch).
  idle?: boolean
  variant?: 'default' | 'destructive'
}

export type DropdownStatus = Pick<DropdownItem, 'status' | 'statusTone' | 'idle'>

export type DropdownSeparator = { kind: 'separator'; id: string }

export type DropdownEntry = DropdownItem | DropdownSeparator

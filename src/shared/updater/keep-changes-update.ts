export type KeepChangesStep = 'checking' | 'fetching' | 'applying' | 'installing' | 'building'

export type KeepChangesProblem =
  | 'source-missing'
  | 'uncommitted-changes'
  | 'merge-commits'
  | 'no-changes'
  | 'newer-than-release'
  | 'outdated'
  | 'missing-tools'
  | 'disk-space'
  | 'fetch-failed'
  | 'apply-failed'
  | 'build-failed'
  | 'incompatible'
  | 'open-terminals'
  | 'other-instances'
  | 'switch-failed'
  | 'new-version-failed'
  | 'interrupted'

export type KeepChangesStatus =
  | { phase: 'idle' }
  | { phase: 'working'; version: string; step: KeepChangesStep; startedAt: number }
  | {
      phase: 'conflict'
      version: string
      /** Subject of the user's commit that stopped. */
      change: string
      files: string[]
      folder: string
      /** The user's own checkout, which nobody may edit while resolving. */
      checkout: string
      /** Continue was pressed while these files still had conflicts. */
      unresolved?: true
    }
  | {
      phase: 'stopped'
      version: string
      problem: KeepChangesProblem
      /** File names, commit subjects, tool names, a count or an error message, depending on `problem`. */
      details?: string[]
      logPath?: string
      /** Set when a switch stopped rather than the update before it. */
      switching?: 'switch' | 'go-back'
      /** Where the moved changes are, once they exist. */
      source?: { folder: string; checkout: string }
    }
  | { phase: 'ready'; version: string; changes: string[]; alreadyOfficial: string[] }
  | { phase: 'switching'; version: string }
  | { phase: 'switched'; version: string; wentBack: boolean }

export type KeepChangesSnapshot = {
  status: KeepChangesStatus
  /** The app replaced by the last switch, still on disk. */
  previousVersion: string | null
}

export type KeepChangesAction =
  | { type: 'start'; version: string }
  /** Resumes after a stop or a conflict. */
  | { type: 'continue'; withoutUncommitted?: boolean }
  | { type: 'choose-source' }
  | { type: 'cancel' }
  | { type: 'switch' }
  | { type: 'go-back' }
  | { type: 'finish' }
  | { type: 'show-folder' }
  | { type: 'show-log' }

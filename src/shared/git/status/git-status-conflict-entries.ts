import { lstat } from 'node:fs/promises'
import * as path from 'node:path'
import type {
  GitConflictKind,
  GitFileStatus,
  GitStatusEntry,
  GitSubmoduleStatus
} from './git-status-types'
import { decodeGitCQuotedPath } from '../../text/git-cquoted-path'
import { joinWslUncGitPath } from '../../file-access/wsl-paths'

const OCTAL_FILE_MODE = /^[0-7]{6}$/
const GITLINK_MODE = '160000'

// The conflict is about the commit; changes inside the submodule are not part of it.
const SUBMODULE_CONFLICT: GitSubmoduleStatus = {
  commitChanged: false,
  trackedChanges: false,
  untrackedChanges: false
}

/** Porcelain v2 `u` records are space-separated (not tab); the path is field 10+ and may contain spaces. */
export function unmergedRecordPath(line: string): string {
  return decodeGitCQuotedPath(line.split(' ').slice(10).join(' '))
}

export async function parseUnmergedEntry(
  worktreePath: string,
  line: string
): Promise<GitStatusEntry | null> {
  const parts = line.split(' ')
  const filePath = unmergedRecordPath(line)
  if (!filePath) {
    return null
  }
  return unmergedEntryFromStages(
    worktreePath,
    filePath,
    parts[1],
    [parts[3], parts[4], parts[5]],
    parts[6]
  )
}

type UnmergedStageRecord = { path: string; mode: string; stage: number }

/** Reads one `git ls-files -u -z` record: "<mode> <object> <stage>\t<path>", one per stage. */
export function parseUnmergedStageRecord(record: string): UnmergedStageRecord | null {
  const tab = record.indexOf('\t')
  if (tab === -1) {
    return null
  }
  const [mode, , stageField] = record.slice(0, tab).split(' ')
  const stage = Number(stageField)
  if (!mode || !(stage === 1 || stage === 2 || stage === 3)) {
    return null
  }
  return { path: record.slice(tab + 1), mode, stage }
}

// Git's stagemask (bit n-1 set for stage n) to its porcelain v2 `u` key, as wt-status.c maps it.
const UNMERGED_XY_BY_STAGE_MASK = ['', 'DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']

export function unmergedXyFromStages(stages: readonly number[]): string {
  let stageMask = 0
  for (const stage of stages) {
    stageMask |= 1 << (stage - 1)
  }
  return UNMERGED_XY_BY_STAGE_MASK[stageMask] ?? ''
}

/** modeWorktree is absent when the caller read stages from the index alone. */
export async function unmergedEntryFromStages(
  worktreePath: string,
  filePath: string,
  xy: string,
  stageModes: readonly string[],
  modeWorktree?: string
): Promise<GitStatusEntry | null> {
  const conflictKind = parseConflictKind(xy)
  if (!conflictKind) {
    return null
  }

  // Why: porcelain v2 `u` records lack rename-origin metadata, so oldPath is intentionally omitted.
  return {
    path: filePath,
    area: 'unstaged',
    status: await getConflictCompatibilityStatus(
      worktreePath,
      filePath,
      conflictKind,
      modeWorktree
    ),
    conflictKind,
    conflictStatus: 'unresolved',
    ...(stageModes.includes(GITLINK_MODE) ? { submodule: SUBMODULE_CONFLICT } : {})
  }
}

function parseConflictKind(xy: string): GitConflictKind | null {
  switch (xy) {
    case 'UU':
      return 'both_modified'
    case 'AA':
      return 'both_added'
    case 'DD':
      return 'both_deleted'
    case 'AU':
      return 'added_by_us'
    case 'UA':
      return 'added_by_them'
    case 'DU':
      return 'deleted_by_us'
    case 'UD':
      return 'deleted_by_them'
    default:
      return null
  }
}

// Status is an icon/color compatibility value; conflict badges carry semantics.
// Worktree presence decides it for every kind but both_deleted: a user can delete any conflicted file by hand.
async function getConflictCompatibilityStatus(
  worktreePath: string,
  filePath: string,
  conflictKind: GitConflictKind,
  modeWorktree?: string
): Promise<GitFileStatus> {
  if (conflictKind === 'both_deleted') {
    return 'deleted'
  }

  // mW already contains snapshot-consistent presence (000000 means absent); reprobes cost a 9P/network trip per conflict.
  if (modeWorktree !== undefined && OCTAL_FILE_MODE.test(modeWorktree)) {
    return modeWorktree === '000000' ? 'deleted' : 'modified'
  }

  // lstat like Git's mW: index-only reads have no worktree mode, and a dangling symlink still counts as present.
  try {
    await lstat(joinWslUncGitPath(worktreePath, filePath) ?? path.join(worktreePath, filePath))
    return 'modified'
  } catch (error) {
    // Only definite absence means deleted; other filesystem failures keep the row visible.
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'deleted' : 'modified'
  }
}

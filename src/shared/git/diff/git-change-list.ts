import type { GitBranchChangeEntry } from './git-diff-compare-types'
import type { GitBranchChangeStatus } from '../status/git-status-types'
import { gitExecutableBitChange } from '../status/git-executable-bit-change'
import { parseNumstat } from '../status/git-uncommitted-line-stats'

const CHANGE_STATUS: Record<string, GitBranchChangeStatus> = {
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied'
}

/** One `git diff --raw` header field; the paths follow as their own NUL-delimited fields. */
export const GIT_RAW_CHANGE_HEADER =
  /^:(?<oldMode>[0-7]{6}) (?<newMode>[0-7]{6}) [0-9a-f]+ (?<newOid>[0-9a-f]+) (?<code>[A-Z])\d*$/

// Count the same renames, copies and recorded gitlinks in commit totals and file rows.
export const GIT_COMMITTED_DIFF_OPTIONS = ['-M', '-C', '--ignore-submodules=dirty'] as const

export function gitChangeListArgs(fromOid: string | null, toOid: string): string[] {
  const format = ['--raw', '--numstat', '-z', ...GIT_COMMITTED_DIFF_OPTIONS]
  return fromOid
    ? ['diff', ...format, fromOid, toOid, '--']
    : ['diff-tree', '--root', '--no-commit-id', '-r', ...format, toOid, '--']
}

export function parseGitChangeList(
  stdout: string,
  format: 'raw' | 'name-status' = 'raw'
): GitBranchChangeEntry[] {
  const entries: GitBranchChangeEntry[] = []
  let offset = 0
  function readField(): string {
    const end = stdout.indexOf('\0', offset)
    if (end === -1) {
      throw new Error('Incomplete Git change record')
    }
    const value = stdout.slice(offset, end)
    offset = end + 1
    return value
  }

  // Raw records precede numstat records; filenames are separate NUL-delimited fields.
  while (offset < stdout.length && (format === 'name-status' || stdout[offset] === ':')) {
    const header = readField()
    const match =
      format === 'name-status'
        ? /^(?<code>[A-Z])\d*$/.exec(header)
        : GIT_RAW_CHANGE_HEADER.exec(header)
    if (!match) {
      throw new Error('Invalid Git change record')
    }
    const code = match.groups?.code ?? ''
    const firstPath = readField()
    const oldPath = code === 'R' || code === 'C' ? firstPath : undefined
    const path = oldPath === undefined ? firstPath : readField()
    if (!path || oldPath === '') {
      throw new Error('Missing Git change path')
    }
    entries.push({
      path,
      status: CHANGE_STATUS[code] ?? 'modified',
      ...(code === 'M' || code === 'R'
        ? gitExecutableBitChange(match.groups?.oldMode ?? '', match.groups?.newMode ?? '')
        : {}),
      ...(oldPath === undefined ? {} : { oldPath })
    })
  }
  if (offset === stdout.length) {
    return entries
  }
  const statsByPath = parseNumstat(stdout.slice(offset))
  // Why in place: entries are local records built above, so mutation is unobservable.
  for (const entry of entries) {
    Object.assign(entry, statsByPath.get(entry.path))
  }
  return entries
}

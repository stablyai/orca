import { gitExecutableBitChange } from './git-executable-bit-change'
import type { GitStatusEntry } from './git-status-types'
import { decodeGitCQuotedPath } from '../paths/git-cquoted-path'
import { isAtOrInsideLink } from '../paths/git-shared-link-rows'

/** Parse porcelain v2 incrementally so callers can stop Git at the entry limit instead of buffering output past V8’s string ceiling.
 * Carry partial newline-delimited records between chunks. Defer unmerged u rows to caller resolution (using mW presence), but count them toward the cap. */
export type BranchMetadata = {
  head?: string
  branch?: string
  upstreamName?: string
  upstreamAheadBehind?: { ahead: number; behind: number }
}

export type StatusPorcelainRecord =
  | { type: 'entry'; entry: GitStatusEntry }
  | { type: 'unmerged'; line: string }

export class StatusPorcelainParser {
  private carry = ''
  private count = 0
  private skippedByteCount = 0

  readonly entries: GitStatusEntry[] = []
  readonly ignoredPaths: string[] = []
  /** Raw `u ` lines for the caller to resolve asynchronously. */
  readonly unmergedLines: string[] = []
  /** Changed records in Git's output order, including deferred unmerged rows. */
  readonly statusRecords: StatusPorcelainRecord[] = []
  readonly branch: BranchMetadata = {}

  /** Untracked rows at or inside these verified shared links are skipped before they count toward the cap. */
  constructor(private readonly sharedLinks: readonly string[] = []) {}

  /** UTF-8 bytes of skipped shared-link rows, line endings included; callers budget only the rows kept. */
  get skippedBytes(): number {
    return this.skippedByteCount
  }

  /** Total changed-file entries observed (including any past the limit). */
  get statusLength(): number {
    return this.count
  }

  /** Parse complete lines, carrying any trailing fragment. Return true past the changed-entry limit so callers stop Git; zero disables the cap. */
  update(chunk: string, limit: number): boolean {
    const text = this.carry + chunk
    let start = 0
    while (true) {
      const nl = text.indexOf('\n', start)
      if (nl === -1) {
        break
      }
      // Strip a trailing \r so Windows CRLF output parses cleanly.
      let end = nl
      if (end > start && text.charCodeAt(end - 1) === 13) {
        end -= 1
      }
      this.parseLine(text.slice(start, end), nl + 1 - end)
      start = nl + 1
      if (limit !== 0 && this.count > limit) {
        this.carry = ''
        return true
      }
    }
    this.carry = text.slice(start)
    return false
  }

  /** `? dir/` rows a configured-mode (non `-uall`) scan collapsed; nested repositories also end in `/`. */
  untrackedDirectoryPaths(): string[] {
    const paths: string[] = []
    for (const entry of this.entries) {
      if (entry.area === 'untracked' && entry.path.endsWith('/')) {
        paths.push(entry.path)
      }
    }
    return paths
  }

  /** Splice listed files over their `? dir/` rows, then reapply the cap as `-uall` streaming would. Returns true past the limit. */
  expandUntrackedDirectories(
    filesByDirectory: ReadonlyMap<string, readonly string[]>,
    limit: number
  ): boolean {
    const records: StatusPorcelainRecord[] = []
    const cap = limit === 0 ? Infinity : limit + 1
    for (const record of this.statusRecords) {
      if (records.length >= cap) {
        break
      }
      const files =
        record.type === 'entry' && record.entry.area === 'untracked'
          ? filesByDirectory.get(record.entry.path)
          : undefined
      if (!files) {
        records.push(record)
        continue
      }
      const take = Math.min(files.length, cap - records.length)
      for (let i = 0; i < take; i++) {
        const entry = { path: files[i], status: 'untracked', area: 'untracked' } as const
        records.push({ type: 'entry', entry })
      }
    }
    // Untracked rows follow every changed row and count one each, so -uall stops at exactly limit + 1.
    const exceeded = limit !== 0 && records.length > limit
    this.statusRecords.length = 0
    this.entries.length = 0
    for (const record of records) {
      this.statusRecords.push(record)
      if (record.type === 'entry') {
        this.entries.push(record.entry)
      }
    }
    this.count = records.length
    return exceeded
  }

  /** Flush a final line with no trailing newline (e.g. when git exits). */
  finish(): void {
    if (this.carry.length > 0) {
      this.parseLine(this.carry, 0)
      this.carry = ''
    }
  }

  private parseLine(line: string, lineEndingBytes: number): void {
    if (!line) {
      return
    }
    if (line.startsWith('# branch.oid ')) {
      this.branch.head = line.slice('# branch.oid '.length).trim()
      return
    }
    if (line.startsWith('# branch.head ')) {
      const branchHead = line.slice('# branch.head '.length).trim()
      // Undefined preserves transport compatibility and lets renderer clear detached-HEAD branch state.
      this.branch.branch =
        branchHead && branchHead !== '(detached)' ? `refs/heads/${branchHead}` : undefined
      return
    }
    if (line.startsWith('# branch.upstream ')) {
      this.branch.upstreamName = line.slice('# branch.upstream '.length).trim() || undefined
      return
    }
    if (line.startsWith('# branch.ab ')) {
      const match = line.match(/^# branch\.ab \+(\d+) -(\d+)$/)
      if (match) {
        this.branch.upstreamAheadBehind = {
          ahead: Number.parseInt(match[1], 10),
          behind: Number.parseInt(match[2], 10)
        }
      }
      return
    }
    if (line.startsWith('1 ') || line.startsWith('2 ')) {
      this.parseChangedEntry(line)
      return
    }
    if (line.startsWith('? ')) {
      const path = decodeGitCQuotedPath(line.slice(2))
      if (isAtOrInsideLink(path, this.sharedLinks)) {
        this.skippedByteCount += Buffer.byteLength(line) + lineEndingBytes
        return
      }
      this.push({ path, status: 'untracked', area: 'untracked' })
      return
    }
    if (line.startsWith('! ')) {
      this.ignoredPaths.push(decodeGitCQuotedPath(line.slice(2)))
      return
    }
    if (line.startsWith('u ')) {
      this.count += 1
      this.unmergedLines.push(line)
      this.statusRecords.push({ type: 'unmerged', line })
    }
  }

  private parseChangedEntry(line: string): void {
    // Changed entries: "1 XY sub mH mI mW hH hI path" or
    // "2 XY sub mH mI mW hH hI X<score> path\torigPath"
    const indexStatus = line[2]
    const worktreeStatus = line[3]
    const submoduleEnd = line.indexOf(' ', 5)
    const submodule = line.slice(5, submoduleEnd)
    const headModeEnd = line.indexOf(' ', submoduleEnd + 1)
    const headMode = line.slice(submoduleEnd + 1, headModeEnd)
    const indexModeEnd = line.indexOf(' ', headModeEnd + 1)
    const indexMode = line.slice(headModeEnd + 1, indexModeEnd)
    const worktreeModeEnd = line.indexOf(' ', indexModeEnd + 1)
    let start = line.indexOf(' ', worktreeModeEnd + 1) + 1
    const oidEnd = line.indexOf(' ', start)
    const indexOid = line.slice(start, oidEnd)
    start = oidEnd + 1

    if (line.startsWith('2 ')) {
      // Type-2 paths follow nine fixed fields, with oldPath after TAB; retain spaces for row actions and numstat keys.
      const tab = line.indexOf('\t', start)
      start = line.indexOf(' ', start) + 1
      const path = decodeGitCQuotedPath(line.slice(start, tab < 0 ? undefined : tab))
      const oldPath = tab < 0 ? '' : decodeGitCQuotedPath(line.slice(tab + 1))
      if (indexStatus !== '.') {
        this.push({
          path,
          status: parseStatusChar(indexStatus),
          area: 'staged',
          ...(indexMode !== '100644' ? { indexMode } : {}),
          oldPath,
          indexOid,
          ...gitExecutableBitChange(headMode, indexMode),
          ...submoduleStatusField(submodule, indexStatus)
        })
      }
      if (worktreeStatus !== '.') {
        this.push({
          path,
          status: parseStatusChar(worktreeStatus),
          area: 'unstaged',
          oldPath,
          indexOid,
          ...submoduleStatusField(submodule, worktreeStatus)
        })
      }
      return
    }

    const path = decodeGitCQuotedPath(line.slice(start))
    if (indexStatus !== '.') {
      this.push({
        path,
        status: parseStatusChar(indexStatus),
        area: 'staged',
        ...(indexMode !== '100644' ? { indexMode } : {}),
        indexOid,
        ...gitExecutableBitChange(headMode, indexMode),
        ...submoduleStatusField(submodule, indexStatus)
      })
    }
    if (worktreeStatus !== '.') {
      this.push({
        path,
        status: parseStatusChar(worktreeStatus),
        area: 'unstaged',
        indexOid,
        ...submoduleStatusField(submodule, worktreeStatus)
      })
    }
  }

  private push(entry: GitStatusEntry): void {
    this.count += 1
    this.entries.push(entry)
    this.statusRecords.push({ type: 'entry', entry })
  }
}

export function parseStatusChar(char: string): GitStatusEntry['status'] {
  switch (char) {
    case 'M':
      return 'modified'
    case 'A':
      return 'added'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'C':
      return 'copied'
    default:
      return 'modified'
  }
}

export function parseSubmoduleStatus(
  submoduleField: string | undefined,
  statusChar = '.'
): GitStatusEntry['submodule'] {
  if (!submoduleField?.startsWith('S')) {
    return undefined
  }
  return {
    commitChanged: submoduleField[1] === 'C' || (submoduleField === 'S...' && statusChar === 'M'),
    trackedChanges: submoduleField[2] === 'M',
    untrackedChanges: submoduleField[3] === 'U'
  }
}

function submoduleStatusField(
  submoduleField: string | undefined,
  statusChar: string
): { submodule: GitStatusEntry['submodule'] } | {} {
  const submodule = parseSubmoduleStatus(submoduleField, statusChar)
  return submodule ? { submodule } : {}
}

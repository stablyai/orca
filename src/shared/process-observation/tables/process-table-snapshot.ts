import {
  hasMaskedLineTerminator,
  lineTerminatorMask,
  readSignedCol,
  readUnsignedCol,
  ScanCursor,
  scanNonWhitespace,
  scanTailAfterStat,
  skipWhitespace,
  trimEndWhitespace
} from './process-table-scan'

export type ProcessTableRow = {
  pid: number
  ppid: number
  /** Process group id. Optional only on rows produced by the legacy parser input shape. */
  pgid?: number
  /** Terminal foreground process group id (`0`/`-1` means no controlling tty). */
  tpgid?: number
  /** Controlling terminal name, when the host process table provides it. */
  tty?: string
  /** Opaque host process start marker (Linux /proc ticks or host ps marker). */
  startTime?: string
  stat: string
  command: string
}

// Guard process at module load: sandboxed renderers import this half and a bare read would crash the chunk/app.
const HOST_IS_DARWIN = typeof process !== 'undefined' && process.platform === 'darwin'

/** Columns used by the evidence reader. Keep command last so its spaces survive parsing. */
export const PS_ARGS = (
  HOST_IS_DARWIN
    ? ['-axo', 'pid=,ppid=,pgid=,tpgid=,stat=,tty=,lstart=,command=']
    : ['-axo', 'pid=,ppid=,pgid=,tpgid=,stat=,tty=,etimes=,command=']
) as readonly string[]

/** Cheap tier proves unchanged subtrees, never process names. Drop costly macOS tty (0.29/0.34s at 1,900 processes)
 * and Linux argv (1.15s); omit ticking etimes and read stable /proc starts for the pane subtree. */
export const CHEAP_PS_ARGS = (
  HOST_IS_DARWIN
    ? ['-axo', 'pid=,ppid=,pgid=,tpgid=,stat=,lstart=']
    : ['-axo', 'pid=,ppid=,pgid=,tpgid=,stat=']
) as readonly string[]

/** Shell-proof tier keeps job control/argv, dropping costly unused tty/start columns; enough to name foreground processes,
 * never correlate reused PIDs across captures. */
export const SHELL_FOREGROUND_PS_ARGS = [
  '-axo',
  'pid=,ppid=,pgid=,tpgid=,stat=,command='
] as readonly string[]

/** The name inside ps's `(comm)`, printed when argv was unreadable (another user's process, an exiting one, or a
 * recovery the fork budget withheld): its identity is unknown, so it never proves which program holds a terminal. */
export function unreadableArgvName(command: string): string | null {
  const start = skipWhitespace(command, 0, command.length)
  const end = trimEndWhitespace(command, start, command.length)
  if (
    end - start < 2 ||
    command.charCodeAt(start) !== 0x28 ||
    command.charCodeAt(end - 1) !== 0x29
  ) {
    return null
  }
  const innerStart = start + 1
  const innerEnd = end - 1
  for (let i = innerStart; i < innerEnd; i++) {
    const c = command.charCodeAt(i)
    if (c === 0x0a || c === 0x0d || c === 0x2028 || c === 0x2029) {
      return null
    }
  }
  return command.slice(innerStart, innerEnd)
}

function tokenEqualsUpperAscii(s: string, start: number, end: number, expected: string): boolean {
  if (end - start !== expected.length) {
    return false
  }
  for (let i = 0; i < expected.length; i++) {
    const c = s.charCodeAt(start + i)
    if ((c >= 0x61 && c <= 0x7a ? c - 0x20 : c) !== expected.charCodeAt(i)) {
      return false
    }
  }
  return true
}

const STRICT_HEADERS = ['PID', 'PPID', 'PGID', 'TPGID', 'STAT', 'COMMAND'] as const

function isStrictHeaderLine(s: string, start: number, end: number): boolean {
  const first = s.charCodeAt(start)
  if (first !== 0x50 && first !== 0x70) {
    return false
  }
  let pos = start
  for (let i = 0; i < STRICT_HEADERS.length; i++) {
    const tokenEnd = scanNonWhitespace(s, pos, end)
    if (!tokenEqualsUpperAscii(s, pos, tokenEnd, STRICT_HEADERS[i]!)) {
      return false
    }
    if (i === STRICT_HEADERS.length - 1) {
      return tokenEnd === end
    }
    pos = skipWhitespace(s, tokenEnd, end)
    if (pos <= tokenEnd || pos >= end) {
      return false
    }
  }
  return false
}

const MAX_SAFE = Number.MAX_SAFE_INTEGER

/** Match shell-tier columns exactly: the full parser’s optional tty/start pair eats argv like python 3 app.py and misreads zombies.
 * Drop invalid rows, but reject empty captures so missing data cannot prove the shell exited. */
export function parseShellForegroundRows(
  stdout: string,
  options?: { strict?: boolean }
): ProcessTableRow[] {
  const strict = options?.strict === true
  const rows: ProcessTableRow[] = []
  const len = stdout.length
  const termMask = lineTerminatorMask(stdout)
  const cur = new ScanCursor()
  let pos = 0

  while (pos <= len) {
    const nl = stdout.indexOf('\n', pos)
    const lineEnd = nl === -1 ? len : nl
    const start = skipWhitespace(stdout, pos, lineEnd)
    const end = trimEndWhitespace(stdout, start, lineEnd)
    pos = lineEnd + 1
    if (start >= end) {
      continue
    }

    cur.p = start | 0
    const pid = readUnsignedCol(stdout, end, cur)
    const ppid = readUnsignedCol(stdout, end, cur)
    const pgid = readSignedCol(stdout, end, cur)
    const tpgid = readSignedCol(stdout, end, cur)
    const statStart = cur.p
    const statEnd = scanNonWhitespace(stdout, statStart, end)
    const cmdStart = skipWhitespace(stdout, statEnd, end)

    const matched =
      !Number.isNaN(pid) &&
      !Number.isNaN(ppid) &&
      !Number.isNaN(pgid) &&
      !Number.isNaN(tpgid) &&
      statEnd > statStart &&
      (strict
        ? cmdStart === end ||
          termMask === 0 ||
          !hasMaskedLineTerminator(stdout, cmdStart, end, termMask)
        : cmdStart < end &&
          (termMask === 0 || !hasMaskedLineTerminator(stdout, cmdStart, end, termMask)))

    if (strict) {
      if (
        !matched ||
        !(pid >= 1 && pid <= MAX_SAFE) ||
        !(ppid >= 0 && ppid <= MAX_SAFE) ||
        !(pgid >= 0 && pgid <= MAX_SAFE) ||
        !(tpgid >= -1 && tpgid <= MAX_SAFE)
      ) {
        throw new ProcessTableCaptureError('malformed_row')
      }
      rows.push({
        pid,
        ppid,
        pgid,
        tpgid,
        stat: stdout.slice(statStart, statEnd),
        command: cmdStart < end ? stdout.slice(cmdStart, end) : ''
      })
    } else if (matched && pid >= 1 && pid <= MAX_SAFE) {
      rows.push({
        pid,
        ppid,
        pgid,
        tpgid,
        stat: stdout.slice(statStart, statEnd),
        command: stdout.slice(cmdStart, end)
      })
    }
  }
  if (rows.length === 0) {
    throw new ProcessTableCaptureError('empty_capture')
  }
  return rows
}

export type CheapProcessTableRow = {
  pid: number
  ppid: number
  pgid: number
  tpgid: number
  stat: string
  /** Host start marker when the column set carries one (macOS `lstart`). */
  startTime?: string
  /** Sub-second start from the macOS native reader; absent when ps answered. */
  startedAtMs?: number
}

/** Lenient cheap rows only make fingerprints differ and trigger strict capture; empty still means unreadable, never no processes. */
export function parseCheapProcessTableRows(stdout: string): CheapProcessTableRow[] {
  const rows: CheapProcessTableRow[] = []
  const len = stdout.length
  const termMask = lineTerminatorMask(stdout)
  const cur = new ScanCursor()
  let pos = 0

  while (pos <= len) {
    const nl = stdout.indexOf('\n', pos)
    const lineEnd = nl === -1 ? len : nl
    const start = skipWhitespace(stdout, pos, lineEnd)
    const end = trimEndWhitespace(stdout, start, lineEnd)
    pos = lineEnd + 1
    if (start >= end) {
      continue
    }

    cur.p = start | 0
    const pid = readUnsignedCol(stdout, end, cur)
    if (!(pid >= 1 && pid <= MAX_SAFE)) {
      continue
    }
    const ppid = readUnsignedCol(stdout, end, cur)
    const pgid = readSignedCol(stdout, end, cur)
    const tpgid = readSignedCol(stdout, end, cur)
    const statStart = cur.p
    const statEnd = scanNonWhitespace(stdout, statStart, end)
    if (Number.isNaN(ppid) || Number.isNaN(pgid) || Number.isNaN(tpgid) || statEnd <= statStart) {
      continue
    }
    const restStart = skipWhitespace(stdout, statEnd, end)
    if (restStart < end) {
      if (termMask !== 0 && hasMaskedLineTerminator(stdout, restStart, end, termMask)) {
        continue
      }
      rows.push({
        pid,
        ppid,
        pgid,
        tpgid,
        stat: stdout.slice(statStart, statEnd),
        startTime: stdout.slice(restStart, end)
      })
    } else {
      rows.push({ pid, ppid, pgid, tpgid, stat: stdout.slice(statStart, statEnd) })
    }
  }
  if (rows.length === 0) {
    throw new ProcessTableCaptureError('empty_capture')
  }
  return rows
}

// Node’s 1MB default overflows busy captures (~326KB/1,460 rows; 5KB argv is ordinary), making all reads unverifiable.
// Match pty-descendant-termination.ts’s 32MB ceiling.
export const PS_MAX_BUFFER_BYTES = 32 * 1024 * 1024

/** TTL beyond capture duration; reported age includes both. Renderer cadence also needs this bound,
 * so keep it out of the node:child_process reader graph. */
export const PROCESS_TABLE_SNAPSHOT_MAX_STALENESS_MS = 500

/** Parse legacy/evidence ps rows with CRLF tolerance; anchored greedy final command preserves internal spaces. */
export function parseProcessTableRows(stdout: string): ProcessTableRow[] {
  const rows: ProcessTableRow[] = []
  const len = stdout.length
  const termMask = lineTerminatorMask(stdout)
  const cur = new ScanCursor()
  let pos = 0

  while (pos <= len) {
    const nl = stdout.indexOf('\n', pos)
    const lineEnd = nl === -1 ? len : nl
    const rawEnd =
      termMask !== 0 && lineEnd < len && lineEnd > pos && stdout.charCodeAt(lineEnd - 1) === 0x0d
        ? lineEnd - 1
        : lineEnd
    let start = pos
    while (start < rawEnd && stdout.charCodeAt(start) === 0x20) {
      start++
    }
    if (start < rawEnd) {
      const c = stdout.charCodeAt(start)
      if (c < 0x20 || c >= 0xa0) {
        start = skipWhitespace(stdout, start, rawEnd)
      }
    }
    const end =
      rawEnd > start && stdout.charCodeAt(rawEnd - 1) > 0x20 && stdout.charCodeAt(rawEnd - 1) < 0xa0
        ? rawEnd
        : trimEndWhitespace(stdout, start, rawEnd)
    pos = lineEnd + 1
    if (start >= end) {
      continue
    }

    cur.p = start | 0
    const pid = readUnsignedCol(stdout, end, cur)
    const ppid = readUnsignedCol(stdout, end, cur)
    const afterPpid = cur.p
    if (Number.isNaN(pid) || Number.isNaN(ppid) || afterPpid >= end) {
      continue
    }

    // Greedy branch 1: with pgid & tpgid (macOS lstart + Linux evidence rows).
    const pgid = readSignedCol(stdout, end, cur)
    if (!Number.isNaN(pgid)) {
      const tpgid = readSignedCol(stdout, end, cur)
      if (!Number.isNaN(tpgid)) {
        const statStart = cur.p
        const statEnd = scanNonWhitespace(stdout, statStart, end)
        if (statEnd > statStart) {
          const kind = scanTailAfterStat(stdout, statEnd, end, termMask, true, cur)
          if (kind === 2) {
            rows.push({
              pid,
              ppid,
              pgid,
              tpgid,
              stat: stdout.slice(statStart, statEnd),
              tty: stdout.slice(cur.ttyStart, cur.ttyEnd),
              startTime: stdout.slice(cur.startStart, cur.startEnd),
              command: stdout.slice(cur.cmdStart, end)
            })
            continue
          }
          if (kind === 1) {
            rows.push({
              pid,
              ppid,
              pgid,
              tpgid,
              stat: stdout.slice(statStart, statEnd),
              command: stdout.slice(cur.cmdStart, end)
            })
            continue
          }
        }
      }
    }

    // Backtrack branch 2: legacy rows without pgid/tpgid (token 3 is stat).
    const statEnd = scanNonWhitespace(stdout, afterPpid, end)
    const kind = scanTailAfterStat(stdout, statEnd, end, termMask, false, cur)
    if (kind === 2) {
      rows.push({
        pid,
        ppid,
        stat: stdout.slice(afterPpid, statEnd),
        tty: stdout.slice(cur.ttyStart, cur.ttyEnd),
        startTime: stdout.slice(cur.startStart, cur.startEnd),
        command: stdout.slice(cur.cmdStart, end)
      })
    } else if (kind === 1) {
      rows.push({
        pid,
        ppid,
        stat: stdout.slice(afterPpid, statEnd),
        command: stdout.slice(cur.cmdStart, end)
      })
    }
  }
  return rows
}

export class ProcessTableCaptureError extends Error {
  readonly code = 'process_table_unreadable'

  constructor(readonly reason: string) {
    super(`process table unreadable: ${reason}`)
    this.name = 'ProcessTableCaptureError'
  }
}

/** Require every nonframing row: silently dropping truncation could falsely prove no agent. Accept kernel/TTY sentinels
 * ppid/pgid=0 and tpgid=-1/0; reject pid<=0, negative ppid/pgid or tpgid<-1. Empty/header-only captures are unreadable. */
export function parseStrictProcessTableRows(stdout: string): ProcessTableRow[] {
  const rows: ProcessTableRow[] = []
  const len = stdout.length
  const termMask = lineTerminatorMask(stdout)
  const cur = new ScanCursor()
  let pos = 0

  while (pos <= len) {
    const nl = stdout.indexOf('\n', pos)
    const lineEnd = nl === -1 ? len : nl
    const rawEnd =
      termMask !== 0 && lineEnd < len && lineEnd > pos && stdout.charCodeAt(lineEnd - 1) === 0x0d
        ? lineEnd - 1
        : lineEnd
    let start = pos
    while (start < rawEnd && stdout.charCodeAt(start) === 0x20) {
      start++
    }
    if (start < rawEnd) {
      const c = stdout.charCodeAt(start)
      if (c < 0x20 || c >= 0xa0) {
        start = skipWhitespace(stdout, start, rawEnd)
      }
    }
    const end =
      rawEnd > start && stdout.charCodeAt(rawEnd - 1) > 0x20 && stdout.charCodeAt(rawEnd - 1) < 0xa0
        ? rawEnd
        : trimEndWhitespace(stdout, start, rawEnd)
    pos = lineEnd + 1
    if (start >= end) {
      continue
    }
    const first = stdout.charCodeAt(start)
    if ((first === 0x50 || first === 0x70) && isStrictHeaderLine(stdout, start, end)) {
      continue
    }

    cur.p = start | 0
    const pid = readUnsignedCol(stdout, end, cur)
    const ppid = readUnsignedCol(stdout, end, cur)
    const pgid = readSignedCol(stdout, end, cur)
    const tpgid = readSignedCol(stdout, end, cur)
    const statStart = cur.p
    const statEnd = scanNonWhitespace(stdout, statStart, end)
    const kind =
      Number.isNaN(pid) ||
      Number.isNaN(ppid) ||
      Number.isNaN(pgid) ||
      Number.isNaN(tpgid) ||
      statEnd <= statStart
        ? 0
        : scanTailAfterStat(stdout, statEnd, end, termMask, true, cur)
    if (kind === 0) {
      throw new ProcessTableCaptureError('malformed_row')
    }

    if (
      !(pid >= 1 && pid <= MAX_SAFE) ||
      !(ppid >= 0 && ppid <= MAX_SAFE) ||
      !(pgid >= 0 && pgid <= MAX_SAFE) ||
      !(tpgid >= -1 && tpgid <= MAX_SAFE)
    ) {
      throw new ProcessTableCaptureError('invalid_numeric_field')
    }

    if (kind === 2) {
      rows.push({
        pid,
        ppid,
        pgid,
        tpgid,
        stat: stdout.slice(statStart, statEnd),
        tty: stdout.slice(cur.ttyStart, cur.ttyEnd),
        startTime: stdout.slice(cur.startStart, cur.startEnd),
        command: stdout.slice(cur.cmdStart, end)
      })
    } else {
      rows.push({
        pid,
        ppid,
        pgid,
        tpgid,
        stat: stdout.slice(statStart, statEnd),
        command: stdout.slice(cur.cmdStart, end)
      })
    }
  }
  if (rows.length === 0) {
    throw new ProcessTableCaptureError('empty_capture')
  }
  return rows
}

import type { SearchAccumulator } from '../file-search/text-search'

const MAX_SEARCH_ERROR_BYTES = 4096
const MAX_STDERR_LINE_CHARS = 64 * 1024
const OS_ERROR_SUFFIX = / \(os error (\d+)\)\r?$/

// Why linear: `rg: <path>: <message> (os error N)` parsed without `.+: .+`, which backtracks
// quadratically on a long colon-heavy line such as an invalid user glob.
// The search root (`.`) is excluded: an unopenable root is a failed search, not a skipped path.
function perPathOsError(line: string): string | undefined {
  if (!line.startsWith('rg: ') || line.startsWith('rg: .: ')) {
    return undefined
  }
  const suffix = OS_ERROR_SUFFIX.exec(line)
  if (!suffix) {
    return undefined
  }
  return line.slice(0, suffix.index).includes(': ', 'rg: '.length + 1) ? suffix[1] : undefined
}

export class RipgrepSearchDiagnostics {
  private readonly bytes = Buffer.alloc(MAX_SEARCH_ERROR_BYTES)
  private length = 0
  private partialLine = ''
  private skippedPathCount = 0
  private sawOtherError = false

  /** `skippablePathOsErrors`: per-file OS errors that mean "this host cannot open it", not a failed search. */
  constructor(private readonly skippablePathOsErrors: ReadonlySet<number>) {}

  append(chunk: Buffer | string): void {
    if (!this.sawOtherError) {
      this.classify(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
    }
    if (this.length >= this.bytes.length) {
      return
    }
    this.length +=
      typeof chunk === 'string'
        ? this.bytes.write(chunk, this.length, this.bytes.length - this.length, 'utf8')
        : chunk.copy(this.bytes, this.length, 0, this.bytes.length - this.length)
  }

  failure(
    code: number | null,
    signal: NodeJS.Signals | null,
    acc: SearchAccumulator
  ): Error | null {
    if (code === 0 || code === 1 || (signal && acc.truncated)) {
      return null
    }
    if (code === 2 && this.onlySkippedPaths()) {
      return null
    }
    if (acc.totalMatches > 0) {
      acc.truncated = true
      return null
    }
    const detail = this.bytes.toString('utf8', 0, this.length).trim()
    return new Error(`Search failed (${signal ?? code})${detail ? `: ${detail}` : ''}`)
  }

  private classify(text: string): void {
    const lines = (this.partialLine + text).split('\n')
    this.partialLine = lines.pop() ?? ''
    if (this.partialLine.length > MAX_STDERR_LINE_CHARS) {
      this.sawOtherError = true
      return
    }
    for (const line of lines) {
      this.classifyLine(line)
    }
  }

  private classifyLine(line: string): void {
    if (!line.trim()) {
      return
    }
    const osError = perPathOsError(line)
    if (osError !== undefined && this.skippablePathOsErrors.has(Number(osError))) {
      this.skippedPathCount++
    } else {
      this.sawOtherError = true
    }
  }

  private onlySkippedPaths(): boolean {
    if (this.sawOtherError) {
      return false
    }
    this.classifyLine(this.partialLine)
    this.partialLine = ''
    return !this.sawOtherError && this.skippedPathCount > 0
  }
}

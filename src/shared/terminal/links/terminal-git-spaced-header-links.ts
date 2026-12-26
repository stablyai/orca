import { ROOTED_PATH_START_PATTERN } from './terminal-file-link-detection-ranges'
import type { ParsedTerminalFileLink } from './terminal-links'

// These headers name one path; a quoted name holds escapes this does not decode.
const SINGLE_PATH_HEADER = /^(?:(?:---|\+\+\+) [abciow12]\/|(?:rename|copy) (?:from|to) (?!"))/
const DIFF_COMMAND = 'diff --git '
const DIFF_PREFIX = /^[abciow12]\//
const PARENT_SEGMENT = /(?:^|[\\/:])\.\.(?:[\\/]|$)/

function readPathStarts(line: string): { starts: number[]; length: number } | null {
  const header = SINGLE_PATH_HEADER.exec(line)
  if (header) {
    return { starts: [header[0].length], length: line.length - header[0].length }
  }
  if (!line.startsWith(DIFF_COMMAND)) {
    return null
  }
  // Why: nothing marks where the first of two spaced names ends, so only an unrenamed `a/x y b/x y` splits for certain.
  const paths = line.slice(DIFF_COMMAND.length)
  const middle = (paths.length - 1) / 2
  const oldPath = paths.slice(0, middle)
  const newPath = paths.slice(middle + 1)
  return paths[middle] === ' ' &&
    DIFF_PREFIX.test(oldPath) &&
    DIFF_PREFIX.test(newPath) &&
    oldPath.slice(2) === newPath.slice(2)
    ? {
        starts: [DIFF_COMMAND.length + 2, DIFF_COMMAND.length + middle + 3],
        length: middle - 2
      }
    : null
}

/** Names with spaces in git diff headers, read whole and from the repo root. */
export function detectGitSpacedHeaderLinks(lineText: string): ParsedTerminalFileLink[] {
  // Why: git ends a spaced `---`/`+++` name with a tab, which the terminal buffer holds as spaces.
  const line = lineText.trimEnd()
  const paths = readPathStarts(line)
  if (!paths) {
    return []
  }
  const pathText = line.slice(paths.starts[0], paths.starts[0] + paths.length)
  // Why: git's names stay in the repo, so a rooted or climbing reading (`b/~/my file`, `b/x/../../my file`) would open a file elsewhere.
  if (
    !pathText.includes(' ') ||
    ROOTED_PATH_START_PATTERN.test(pathText) ||
    PARENT_SEGMENT.test(pathText)
  ) {
    return []
  }
  return paths.starts.map((startIndex) => ({
    pathText,
    line: null,
    column: null,
    startIndex,
    endIndex: startIndex + pathText.length,
    displayText: pathText
  }))
}

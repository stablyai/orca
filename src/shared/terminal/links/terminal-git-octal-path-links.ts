import { parseLineColumn } from '../../file-links/file-link-location'
import { decodeGitCQuotedPath } from '../../text/git-cquoted-path'
import type { DetectedTerminalFileLinkRange } from './terminal-file-link-detection-ranges'
import { gitPathText, isGitPathRow } from './terminal-git-brace-rename-links'
import { readGitDiffUnprefixedRange } from './terminal-git-diff-header-path'
import type { ParsedTerminalFileLink } from './terminal-links'

const NON_ASCII_OCTAL_BYTE = /\\[23][0-7]{2}/
// After the closing quote `git grep -n` adds `:line:`, `:line:column:` or, for context, `-line-`.
const GIT_QUOTED_PATH_REGEX =
  /(?<![\p{L}\p{N}\p{M}_/\\])("(?:[^"\\\r\n]|\\.)+")(?:([:=-])(\d+)(?::(\d+))?\2)?/gu

/** Names git's default `core.quotePath` prints as octal bytes (`"docs/\303\251.md"`), decoded. */
export function detectGitOctalPathLinks(lineText: string): {
  fromCwd: ParsedTerminalFileLink[]
  fromRepoRoot: ParsedTerminalFileLink[]
} {
  const fromCwd: ParsedTerminalFileLink[] = []
  const fromRepoRoot: ParsedTerminalFileLink[] = []
  if (!NON_ASCII_OCTAL_BYTE.test(lineText)) {
    return { fromCwd, fromRepoRoot }
  }
  const isRepoRootRow = isGitPathRow(lineText)
  for (const match of lineText.matchAll(GIT_QUOTED_PATH_REGEX)) {
    const [, quoted, , lineDigits, columnDigits] = match
    const text = NON_ASCII_OCTAL_BYTE.test(quoted) ? decodeGitCQuotedPath(quoted) : ''
    // As for an unquoted relative path, a trailing separator (an untracked folder) is no file.
    if (text === '' || text.endsWith('/')) {
      continue
    }
    const endIndex = match.index + quoted.length - 1
    const toLink = (range: DetectedTerminalFileLinkRange): ParsedTerminalFileLink => ({
      pathText: gitPathText(range.text),
      ...parseLineColumn(lineDigits, columnDigits),
      startIndex: range.startIndex + 1,
      endIndex,
      displayText: lineText.slice(range.startIndex + 1, endIndex)
    })
    // Why the quote's index: git's header words end there, as before an unquoted path.
    const asWritten = { text, startIndex: match.index, endIndex }
    const repoRootRange = isRepoRootRow
      ? asWritten
      : readGitDiffUnprefixedRange(lineText, asWritten)
    fromCwd.push(toLink(asWritten))
    if (repoRootRange) {
      fromRepoRoot.push(toLink(repoRootRange))
    }
  }
  return { fromCwd, fromRepoRoot }
}

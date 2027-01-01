import { parseLineColumn } from '../../file-links/file-link-location'
import { decodeGitCQuotedPath } from '../../text/git-cquoted-path'
import type { DetectedTerminalFileLinkRange } from './terminal-file-link-detection-ranges'
import { gitPathText, readGitPathField } from './terminal-git-brace-rename-links'
import { readGitDiffUnprefixedRange } from './terminal-git-diff-header-path'
import type { ParsedTerminalFileLink } from './terminal-links'

// An escaped backslash (`\\303`) starts no octal byte.
const NON_ASCII_OCTAL_BYTE = /(?<!\\)(?:\\\\)*\\[23][0-7]{2}/
// A shortened stat name keeps only its closing quote, so `" => "` opens no path.
// After the closing quote `git grep -n` adds `:line:`, `:line:column:` or, for context, `-line-`.
const GIT_QUOTED_PATH_REGEX =
  /(?<![\p{L}\p{N}\p{M}_/\\])("(?! => ")(?:[^"\\\r\n]|\\.)+")(?:([:=-])(\d+)(?::(\d+))?\2)?/gu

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
  const gitField = readGitPathField(lineText)
  for (const match of lineText.matchAll(GIT_QUOTED_PATH_REGEX)) {
    const [, quoted, , lineDigits, columnDigits] = match
    const text = NON_ASCII_OCTAL_BYTE.test(quoted) ? decodeGitCQuotedPath(quoted) : ''
    // As for an unquoted relative path, a trailing separator (an untracked folder) is no file.
    // Bytes that are not UTF-8 decode to U+FFFD, which could name a different file.
    if (text === '' || text.endsWith('/') || text.includes('\uFFFD')) {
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
    // Git counts the names in stat and summary rows from the repository root too.
    const repoRootRange =
      readGitDiffUnprefixedRange(lineText, asWritten) ??
      (gitField &&
      match.index >= gitField.start &&
      endIndex < gitField.start + gitField.field.length
        ? asWritten
        : null)
    fromCwd.push(toLink(asWritten))
    if (repoRootRange) {
      fromRepoRoot.push(toLink(repoRootRange))
    }
  }
  return { fromCwd, fromRepoRoot }
}

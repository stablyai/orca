import type { DetectedTerminalFileLinkRange } from './terminal-file-link-detection-ranges'

// Why: git diff headers prefix repo-root paths (`a/`, mnemonic `i/`, `1/`); like VS Code, offer them without.
const GIT_DIFF_PATH_PREFIX_PATTERN = /^[abciow12]\//
// Why: git's rename/copy headers (`-M`/`-C`) name repo-root paths with no a/ or b/ prefix.
const GIT_RENAME_COPY_HEADER_PATTERN = /^(?:rename|copy) (?:from|to) /
// Why: a `Binary files a/old and b/new differ` line names both repo-root paths with the a/ b/ prefix.
const GIT_BINARY_FILES_PREFIX = 'Binary files '
const GIT_BINARY_FILES_PATH_JOINER = ' and '
const isGitBinaryFilesPath = (lineText: string, startIndex: number): boolean =>
  lineText.startsWith(GIT_BINARY_FILES_PREFIX) &&
  (startIndex === GIT_BINARY_FILES_PREFIX.length ||
    (startIndex >= GIT_BINARY_FILES_PATH_JOINER.length &&
      lineText.startsWith(
        GIT_BINARY_FILES_PATH_JOINER,
        startIndex - GIT_BINARY_FILES_PATH_JOINER.length
      )))

/** The path a git header line prints relative to the repository root, without its `a/`-style prefix. */
export function readGitDiffUnprefixedRange(
  lineText: string,
  range: DetectedTerminalFileLinkRange
): DetectedTerminalFileLinkRange | null {
  const renameOrCopy = GIT_RENAME_COPY_HEADER_PATTERN.exec(lineText)
  if (renameOrCopy) {
    return range.startIndex === renameOrCopy[0].length ? range : null
  }
  const header = /^[-+]{3} /.test(lineText)
    ? range.startIndex === 4
    : lineText.startsWith('diff --git ') || isGitBinaryFilesPath(lineText, range.startIndex)
  return header && GIT_DIFF_PATH_PREFIX_PATTERN.test(range.text)
    ? { text: range.text.slice(2), startIndex: range.startIndex + 2, endIndex: range.endIndex }
    : null
}

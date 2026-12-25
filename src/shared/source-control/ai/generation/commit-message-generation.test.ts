import { expect, it } from 'vitest'
import { formatCommitHistoryFromGitLog } from './commit-message-generation'

// Catches a parser break: splitting on anything but NUL would corrupt multi-line commit messages.
it('parses NUL-delimited commits with multi-line bodies, CRLF, and literal separators', () => {
  const raw = [
    'feat(git): second commit\r\n\r\nIncludes --- and {stagedPatch} literally.\r\n',
    'fix: first commit\n\nBody line 1\nBody line 2\n',
    ''
  ].join('\0')

  expect(formatCommitHistoryFromGitLog(raw)).toBe(
    'feat(git): second commit\n\nIncludes --- and {stagedPatch} literally.\n\n---\n\nfix: first commit\n\nBody line 1\nBody line 2'
  )
})

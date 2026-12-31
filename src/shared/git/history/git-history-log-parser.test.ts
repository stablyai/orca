import { describe, expect, it } from 'vitest'
import { GIT_HISTORY_COMMIT_FORMAT, parseGitHistoryLog } from './git-history-log-parser'

const HASH = 'a'.repeat(40)

function historyRecord(decorations: string): string {
  return [HASH, 'Author', 'a@example.com', '1700000000', '1700000000', '', decorations, 'Subject']
    .map((field) => field.replaceAll('%', '%%'))
    .join('\n')
}

describe('parseGitHistoryLog', () => {
  // The decorate placeholder proves Git expanded %(decorate); keep the format so old Gits still parse.
  it('parses decoration refs in pinned en name order regardless of the host locale', () => {
    const decorations = [
      'refs/heads/ıfix',
      'refs/heads/ifix',
      'refs/heads/İfix',
      'refs/heads/Ifix'
    ].join('\x1f')
    // Turkish hosts pair I with ı and İ with i; a default-locale sort would order these names differently.
    const expected = ['ifix', 'Ifix', 'İfix', 'ıfix'].sort((a, b) => a.localeCompare(b, 'en'))
    const items = parseGitHistoryLog(`${historyRecord(decorations)}\0`)
    expect(items[0]?.references?.map((ref) => ref.name)).toEqual(expected)
  })
})

describe('GIT_HISTORY_COMMIT_FORMAT', () => {
  it('keeps the NUL-delimited record fields the parser reads', () => {
    expect(GIT_HISTORY_COMMIT_FORMAT.split('%n')).toHaveLength(9)
  })
})

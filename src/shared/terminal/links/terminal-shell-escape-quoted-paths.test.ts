import { describe, expect, it } from 'vitest'
import { allReadings, readingsAt } from './terminal-file-link-readings.test-support'

// Captured from GNU ls 9.4 on a PTY, which joins an apostrophe as `'it'\''s & co.md'`.
describe('GNU ls shell-escape quoted filenames', () => {
  it.each([
    ["-rw-rw-r-- 1 user group 0 Dec 25 13:01 'it'\\''s & co.md'", 'co.md', "it's & co.md"],
    ["-rw-rw-r-- 1 user group 0 Dec 25 13:01 'it'\\''s (copy).md'", '(copy).md', "it's (copy).md"],
    ["-rw-rw-r-- 1 user group 0 Dec 25 13:01 'mix \"q\" it'\\''s.md'", 's.md', `mix "q" it's.md`],
    ["'it'\\''s & co.md'   'amp&ersand.md'   plus+one.md", 'co.md', "it's & co.md"]
  ])('reads the whole quoted name in %s', (lineText, tap, pathText) => {
    expect(readingsAt(lineText, lineText.indexOf(tap))).toContainEqual({
      pathText,
      line: null,
      column: null
    })
    expect(allReadings(lineText).map((reading) => reading.pathText)).not.toContain('s & co.md')
  })
})

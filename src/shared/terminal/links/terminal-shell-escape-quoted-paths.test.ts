import { describe, expect, it } from 'vitest'
import { allReadings, readingsAt } from './terminal-file-link-readings.test-support'

// GNU ls joins an apostrophe as `'it'\''s & co.md'`; `bash -lc` nests a quoted path the same way.
describe('GNU ls shell-escape quoted filenames', () => {
  it.each([
    ["-rw-rw-r-- 1 user group 0 Dec 25 13:01 'it'\\''s & co.md'", 'co.md', "it's & co.md"],
    ["-rw-rw-r-- 1 user group 0 Dec 25 13:01 'it'\\''s (copy).md'", '(copy).md', "it's (copy).md"],
    ["-rw-rw-r-- 1 user group 0 Dec 25 13:01 'mix \"q\" it'\\''s.md'", 's.md', `mix "q" it's.md`],
    ["'it'\\''s & co.md'   'amp&ersand.md'   plus+one.md", 'co.md', "it's & co.md"],
    ["'a\\'\\'' b.md'", 'b.md', "a\\' b.md"],
    ["'a & b.md'\\'''", 'b.md', "a & b.md'"],
    ["bash -lc 'cat '\\''my dir/a b.md'\\'''", 'b.md', 'my dir/a b.md']
  ])('reads the whole quoted name in %s', (lineText, tap, pathText) => {
    expect(readingsAt(lineText, lineText.indexOf(tap))).toContainEqual({
      pathText,
      line: null,
      column: null
    })
  })

  it("reads no shortened name when a $'…' chunk continues it", () => {
    const paths = allReadings("'a'\\''b.md'\\''c'$'\\t''d'").map((reading) => reading.pathText)
    expect(paths).not.toContain("a'b.md")
  })
})

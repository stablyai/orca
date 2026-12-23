import { describe, expect, it } from 'vitest'
import { unescapeLsofName } from './lsof-name-unescape'

const ZWJ = String.fromCodePoint(0x200d)
const BOM = String.fromCodePoint(0xfeff)

// Names as real lsof 4.91 on macOS prints them with LC_ALL=en_US.UTF-8, like the port scan, for
// cwds created with these folder names (the temporary folder shortened to /private/tmp/w).
describe('unescapeLsofName', () => {
  it.each([
    ['a technologist emoji (ZWJ)', '🧑\\xe2\\x80\\x8d💻 code', `🧑${ZWJ}💻 code`],
    ['a byte order mark (U+FEFF)', 'notes \\xef\\xbb\\xbfdraft', `notes ${BOM}draft`],
    ['a backslash right before a ZWJ', 'bs\\\\\\xe2\\x80\\x8dq', `bs\\${ZWJ}q`]
  ])('decodes the bytes lsof escapes in %s', (_label, printed, folder) => {
    expect(unescapeLsofName(`/private/tmp/w/${printed}`)).toBe(`/private/tmp/w/${folder}`)
  })

  it('keeps a literal \\x41 literal', () => {
    expect(unescapeLsofName('/private/tmp/w/\\\\x41 literal')).toBe('/private/tmp/w/\\x41 literal')
  })
})

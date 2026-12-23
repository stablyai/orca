import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from './terminal-links'

describe('plain-text file URIs', () => {
  it('reads the single-slash URI Java prints as its absolute path', () => {
    expect(extractTerminalFileLinks('file:/home/u/a.html:3')[0]).toEqual({
      pathText: '/home/u/a.html',
      line: 3,
      column: null,
      startIndex: 0,
      endIndex: 21,
      displayText: 'file:/home/u/a.html:3'
    })
  })

  it.each(['The file:// protocol is blocked', 'see file:/. here'])(
    'does not read a scheme-only file URI as the root in %s',
    (lineText) => {
      const links = extractTerminalFileLinks(lineText)
      expect(links.some((link) => link.displayText.includes('file:'))).toBe(false)
    }
  )
})

describe('Markdown angle-bracket file URIs', () => {
  it.each([
    [
      '[report](<file:///tmp/my dir/report.md>)',
      'file:///tmp/my dir/report.md',
      '/tmp/my dir/report.md',
      38
    ],
    [
      '[report](<file:///C:/My Dir/report.md>)',
      'file:///C:/My Dir/report.md',
      'C:/My Dir/report.md',
      37
    ]
  ])('reads raw spaces in %s', (lineText, displayText, pathText, endIndex) => {
    expect(extractTerminalFileLinks(lineText)).toEqual([
      {
        pathText,
        line: null,
        column: null,
        startIndex: 10,
        endIndex,
        displayText
      }
    ])
  })
})

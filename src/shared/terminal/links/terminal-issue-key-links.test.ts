import { describe, expect, it } from 'vitest'
import { extractTerminalIssueKeyLinks } from './terminal-issue-key-links'

const KNOWN = new Set(['ENG', 'OPS', 'WEB2'])

function keys(lineText: string): string[] {
  return extractTerminalIssueKeyLinks(lineText, (prefix) => KNOWN.has(prefix)).map(
    (link) => link.key
  )
}

describe('extractTerminalIssueKeyLinks', () => {
  it('links only keys whose prefix a connected tracker owns', () => {
    expect(keys('Fixed ENG-56, see OPS-399 and UTF-8 or SHA-256')).toEqual(['ENG-56', 'OPS-399'])
    expect(keys('WEB2-7 landed')).toEqual(['WEB2-7'])
  })

  it('reports the exact range of each key', () => {
    const line = 'done (ENG-56).'
    expect(extractTerminalIssueKeyLinks(line, (prefix) => KNOWN.has(prefix))).toEqual([
      { key: 'ENG-56', prefix: 'ENG', startIndex: 6, endIndex: 12 }
    ])
  })

  it('ends a key at prose punctuation and Korean text', () => {
    expect(keys('ENG-56. OPS-399: ENG-7, "ENG-8" ENG-9에서')).toEqual([
      'ENG-56',
      'OPS-399',
      'ENG-7',
      'ENG-8',
      'ENG-9'
    ])
  })

  it('ignores keys inside paths, URLs, branch names and longer words', () => {
    expect(
      keys(
        [
          'https://linear.app/acme/issue/ENG-56/title',
          'feat/ENG-56-fix',
          'XENG-56',
          'xENG-56',
          '1ENG-56',
          '_ENG-56',
          'ENG-56abc',
          'ENG-56.txt',
          'v1.ENG-56',
          'ENG-56/foo',
          'C:\\work\\ENG-56\\notes',
          'https://example.com/?issue=ENG-56&view=full',
          'https://example.com/page#ENG-56',
          'eng-56',
          'ENG-0'
        ].join(' ')
      )
    ).toEqual([])
  })

  it('still links a key written next to a URL', () => {
    expect(keys('https://example.com/a ENG-56 (OPS-7)')).toEqual(['ENG-56', 'OPS-7'])
    expect(keys('ENG-56,https://example.com')).toEqual(['ENG-56'])
    expect(keys('?ENG-1?ENG-2 https://example.com/?a=ENG-3&b=ENG-4 ENG-5')).toEqual([
      'ENG-1',
      'ENG-2',
      'ENG-5'
    ])
  })
})

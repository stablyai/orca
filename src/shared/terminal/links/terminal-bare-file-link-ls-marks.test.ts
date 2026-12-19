import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from './terminal-links'

function readLinks(lineText: string): string[] {
  return extractTerminalFileLinks(lineText).map(
    (link) =>
      `${link.pathText}:${link.line ?? '-'}:${link.column ?? '-'} ${link.startIndex}-${link.endIndex}`
  )
}

describe('bare filename links in `ls -F` output', () => {
  it('reads the executable and symlink marks off the filename, not as globs', () => {
    expect(readLinks('run.sh*  link.txt@  *.txt  notes.*')).toEqual([
      'run.sh:-:- 0-6',
      'link.txt:-:- 9-17'
    ])
  })

  it('links extensionless executables and symlinks marked by ls -F', () => {
    expect(readLinks('run*  deploy@  123*  *.txt')).toEqual(['run:-:- 0-3', 'deploy:-:- 6-12'])
  })
})

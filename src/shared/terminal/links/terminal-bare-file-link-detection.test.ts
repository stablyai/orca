import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from './terminal-links'

function pathTexts(lineText: string): string[] {
  return extractTerminalFileLinks(lineText).map((link) => link.pathText)
}

describe('bare filename links', () => {
  it('reads a dotfile printed without a directory but not a run of dots', () => {
    expect(pathTexts('\tmodified:   .gitignore')).toEqual(['.gitignore'])
    expect(pathTexts(' M .env.local')).toEqual(['.env.local'])
    expect(pathTexts('. ..')).toEqual([])
  })
})

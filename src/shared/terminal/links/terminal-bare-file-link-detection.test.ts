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

  it('links a filename that starts with two dots', () => {
    expect(pathTexts('?? ..notes.md')).toEqual(['..notes.md'])
    expect(pathTexts('. .. ...')).toEqual([])
  })

  it('links only the file of a root-level pytest node id, not a C++ or Rust path', () => {
    const spans = (lineText: string) =>
      extractTerminalFileLinks(lineText).map(({ displayText, startIndex, line }) => ({
        displayText,
        startIndex,
        line
      }))
    expect(spans('FAILED test_class.py::TestClass::test_two[1] - assert False')).toEqual([
      { displayText: 'test_class.py', startIndex: 7, line: null }
    ])
    expect(spans('std::vector<int> v; Foo::Bar::baz(); use crate::module;')).toEqual([])
  })

  it('links a psql file in the current folder without the program name', () => {
    expect(extractTerminalFileLinks('psql:seed.sql:3: ERROR:  syntax error')).toMatchObject([
      { pathText: 'seed.sql', line: 3 }
    ])
  })
})

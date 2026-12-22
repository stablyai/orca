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

  it('links a psql file in the current folder without the program name', () => {
    expect(extractTerminalFileLinks('psql:seed.sql:3: ERROR:  syntax error')).toMatchObject([
      { pathText: 'seed.sql', line: 3 }
    ])
  })

  it.each([
    [
      '我更新了 package.json、tsconfig.json 和 README.md。',
      ['package.json', 'tsconfig.json', 'README.md']
    ],
    ['修改（.env）：见「設定.md」，或“config.yaml”', ['.env', '設定.md', 'config.yaml']],
    ['└─a.ts', ['a.ts']],
    ['notes.md:12:3个文件，共5', ['notes.md']],
    ['报告（终稿）.md', []],
    ['docker-entrypoint.s…', []]
  ])('ends a name at prose punctuation: %s', (lineText, expected) => {
    expect(pathTexts(lineText)).toEqual(expected)
  })
})

import { describe, expect, it } from 'vitest'
import { parseShellArgs, UnclosedShellQuoteError } from './shell-args'

describe('parseShellArgs', () => {
  it('keeps a quoted empty string as its own argument', () => {
    expect(parseShellArgs('storage local set "my\tkey" ""')).toEqual([
      'storage',
      'local',
      'set',
      'my\tkey',
      ''
    ])
    expect(parseShellArgs("fill\t@e1\t''\t'next\tword'")).toEqual(['fill', '@e1', '', 'next\tword'])
  })

  it('does not make empty words from repeated spaces or quotes next to text', () => {
    expect(parseShellArgs('a  ""x  b')).toEqual(['a', 'x', 'b'])
  })

  it.each([
    [String.raw`fill @e1 "say \"hi there\""`, ['fill', '@e1', 'say "hi there"']],
    [
      String.raw`eval "document.querySelector(\"h1\").textContent"`,
      ['eval', 'document.querySelector("h1").textContent']
    ],
    [String.raw`fill @e1 it\'s next`, ['fill', '@e1', "it's", 'next']],
    [String.raw`upload @e1 "C:\my files\\" next`, ['upload', '@e1', 'C:\\my files\\', 'next']]
  ])('reads backslash-escaped quotes in %s', (input, expected) => {
    expect(parseShellArgs(input)).toEqual(expected)
  })

  it.each([
    [String.raw`upload @e1 "C:\my files\a.png"`, ['upload', '@e1', String.raw`C:\my files\a.png`]],
    [String.raw`upload @e1 \\srv\share\a.png`, ['upload', '@e1', String.raw`\\srv\share\a.png`]],
    [String.raw`eval "a.split(/\s+/)"`, ['eval', String.raw`a.split(/\s+/)`]],
    [String.raw`eval "x = 'it\'s'"`, ['eval', String.raw`x = 'it\'s'`]],
    [String.raw`eval 'a("\"")'`, ['eval', String.raw`a("\"")`]],
    [String.raw`fill @e1 'C:\Users\Me\' next`, ['fill', '@e1', 'C:\\Users\\Me\\', 'next']]
  ])('keeps other backslashes in %s', (input, expected) => {
    expect(parseShellArgs(input)).toEqual(expected)
  })

  it.each([
    String.raw`fill @e1 "C:\Users\Me\"`,
    String.raw`fill @e1 "C:\Users\Me\" next`,
    "fill @e1 it's",
    'eval "document.title'
  ])('rejects unclosed quotes in %s', (input) => {
    expect(() => parseShellArgs(input)).toThrow(UnclosedShellQuoteError)
  })
})

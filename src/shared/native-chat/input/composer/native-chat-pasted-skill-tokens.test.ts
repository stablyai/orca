import { expect, it } from 'vitest'
import { isWrittenSkillFile, pastedSkillTokens } from './native-chat-pasted-skill-tokens'

const EMPTY = { before: '', after: '', previous: '', next: '' }
const named = (text: string, prefix: '/' | '$' = '/', draft = EMPTY): string[] =>
  pastedSkillTokens(text, prefix, draft).map(({ from, to }) => text.slice(from, to))

it('reads each skill a paste calls, with the file written after it', () => {
  expect(named('/a-b /c:d /sharpen ')).toEqual(['/a-b', '/c:d', '/sharpen'])
  expect(named('/s1 (~/x y/s1/SKILL.md) /s2 (note) fix\n/s3 (C:\\s\\s3\\SKILL.md)')).toEqual([
    '/s1 (~/x y/s1/SKILL.md)',
    '/s2',
    '/s3 (C:\\s\\s3\\SKILL.md)'
  ])
  expect(named('Please use $review (/old/review/SKILL.md).', '$')).toEqual([
    '$review (/old/review/SKILL.md)'
  ])
  expect(named('Please use $review (/old/review/SKILL.md)/extra', '$')).toEqual([])
  expect(named('$review /review $HOME $5', '$')).toEqual(['$review'])
})

it('leaves paths, links, words and code in a paste alone', () => {
  expect(named('/Users/a/b a/b https://x.dev/sharpen (/sharpen) ')).toEqual([])
  expect(named('```sh\n/s1\n```\n/s2')).toEqual(['/s2'])
  // The fence is the draft's own.
  expect(named('/s1 ', '/', { ...EMPTY, before: '```\n' })).toEqual([])
  expect(named('`x` /s1 `a /s2` ``b ` /s3`` /s4 \\` /s5')).toEqual(['/s1', '/s4', '/s5'])
  // A span left open runs to the end of its line.
  expect(named('`a /s1\n/s2')).toEqual(['/s2'])
  expect(named('/s1', '/', { ...EMPTY, before: '`a ', after: ' b`', next: ' ' })).toEqual([])
})

it('ends inline code at a new block, which a paragraph’s line like `2. ` is not', () => {
  expect(named('Try `1. inspect\n2. /s1 now` then /s2')).toEqual(['/s2'])
  expect(named('- Try `1. inspect\n  2. /s1 now` then /s2')).toEqual(['/s2'])
  expect(named('- Try `1. inspect\n  2. $review now` then $ship', '$')).toEqual(['$ship'])
  expect(named('> Try `a\n> 2. /s1 b` /s2')).toEqual(['/s2'])
  for (const text of [
    '- a `open\n- b /s1 `',
    '- 1. a `open\n  2. b /s1 `',
    '1. a `open\n2. b /s1 `',
    'a `open\n1. b /s1 `',
    'a `open\n\n2. b /s1 `',
    '# a `open\n2. b /s1 `',
    'a `open\n> 2. b /s1 `',
    'a `open\n```\nx\n```\n2. b /s1 `',
    'a `open\n<div>\n2. b /s1 `',
    'a `open\n2. b\n- c /s1 `',
    'a `open\n2. b\n| c | /s1 ` |\n|---|---|'
  ]) {
    expect(named(text), text).toEqual(['/s1'])
  }

  const chunk = 'Try `x\n2. y`\n'
  const start400 = performance.now()
  expect(named(`${chunk.repeat(400)}$review`, '$')).toEqual(['$review'])
  const ms400 = performance.now() - start400
  const start1600 = performance.now()
  expect(named(`${chunk.repeat(1600)}$review`, '$')).toEqual(['$review'])
  const ms1600 = performance.now() - start1600
  expect(ms1600).toBeLessThan(Math.max(120, ms400 * 12))
})

it('joins no skill onto the word, path or name it is pasted against', () => {
  const after = (previous: string) => ({ ...EMPTY, before: previous, previous })
  expect(named('/s1', '/', after('a'))).toEqual([])
  expect(named('/s1', '/', { ...EMPTY, after: '/bin', next: '/' })).toEqual([])
  expect(named('/s1 (~/s1/SKILL.md)', '/', after('a'))).toEqual(['/s1 (~/s1/SKILL.md)'])
  expect(named('/s1', '/', after('改'))).toEqual(['/s1'])
})

it('finds a file written under ~ only in the home it stands for', () => {
  const is = (written: string, file: string, home?: string) =>
    isWrittenSkillFile(` (${written})`, file, home)
  const skill = '~/.agents/skills/s1/SKILL.md'
  expect(is(skill, '/data/me/.agents/skills/s1/SKILL.md', '/data/me')).toBe(true)
  expect(is(skill, '/data/me/repo/.agents/skills/s1/SKILL.md', '/data/me')).toBe(false)
  // A path that looks like a home proves nothing about whose it is.
  expect(is(skill, '/Users/me/.agents/skills/s1/SKILL.md')).toBe(false)
  expect(is(skill, '/.agents/skills/s1/SKILL.md', '')).toBe(false)
  expect(
    is(
      '~\\.agents\\skills\\s1\\SKILL.md',
      'C:\\Users\\me\\.agents\\skills\\s1\\SKILL.md',
      'C:\\Users\\me'
    )
  ).toBe(true)
  expect(is('/old/s1/SKILL.md', '/active/s1/SKILL.md')).toBe(false)
})

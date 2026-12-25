import { expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

it('keeps a ** that is a glob, math or **kwargs and drops ** marks around words', () => {
  for (const line of [
    'Rename src/**/*.test.ts to e2e/**/*.spec.ts',
    'Compute 2**10 and 2**20',
    'pass **kwargs and **opts through',
    'a ** b ** c'
  ]) {
    expect(markdownPlainLine(line)).toBe(line)
  }
  expect(markdownPlainLine('**Done:** ran `pnpm test` and **all** passed')).toBe(
    'Done: ran pnpm test and all passed'
  )
  expect(markdownPlainLine('**Plan:** do 2**3 now')).toBe('Plan: do 2**3 now')
  expect(markdownPlainLine('这是**重要**的 **(optional)** ***x***')).toBe('这是重要的 (optional) x')
  expect(markdownPlainLine('see **docs/** and **https://x.com/**.')).toBe(
    'see docs/ and https://x.com/.'
  )
  expect(markdownPlainLine('**src/**/x** and **1**st, **10**kg')).toBe('src/**/x and 1st, 10kg')
  expect(markdownPlainLine('**Run:**`npm` and **[API](u)**s')).toBe('Run:npm and APIs')
  expect(markdownPlainLine('**Note**[1](#note) and **one **two** three**')).toBe(
    'Note1 and one two three'
  )
  expect(markdownPlainLine('**[docs](src/**)** and **![alt](img/**)**')).toBe('docs and alt')
  expect(markdownPlainLine('**a **b **c **d** e** f** g**')).toBe('a b c d e f g')
})

it('reads a long bold glob without backtracking blowup', () => {
  const glob = 'src/**/'.repeat(2000)
  expect(markdownPlainLine(`**${glob}x** and 2**3`)).toBe(`${glob}x and 2**3`)
})

it('keeps double-star extension globs literal in plain text and inside bold', () => {
  for (const line of [
    'Match src/**.ts and test/**.ts',
    String.raw`C:\repo\**.ts and C:\test\**.ts`
  ]) {
    expect(markdownPlainLine(line)).toBe(line)
  }
  expect(markdownPlainLine('**Update src/**.ts**')).toBe('Update src/**.ts')
})

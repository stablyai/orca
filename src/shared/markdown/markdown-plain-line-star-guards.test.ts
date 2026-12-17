import { expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

// A `**` that a glob, exponent or kwargs needs survives; only real bold pairs drop.
it('keeps ** in globs, exponents and kwargs and drops real bold pairs', () => {
  for (const line of [
    'Rename src/**/*.test.ts to e2e/**/*.spec.ts',
    'Compute 2**10 and 2**20',
    'pass **kwargs and **opts through',
    'a ** b ** c'
  ]) {
    expect(markdownPlainLine(line)).toBe(line)
  }
  expect(markdownPlainLine('a **bold** word')).toBe('a bold word')
  expect(markdownPlainLine('**https://x.com/**.')).toBe('https://x.com/.')
})

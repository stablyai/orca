import { expect, it } from 'vitest'
import { markdownPlainLine } from './markdown-plain-line'

it('keeps ** in globs, math and kwargs and drops ** marks around words', () => {
  for (const line of [
    'Rename src/**/*.test.ts to e2e/**/*.spec.ts',
    'Compute 2**10 and 2**20',
    'pass **kwargs and **opts through',
    'a ** b ** c',
    'x**2 + y**2'
  ]) {
    expect(markdownPlainLine(line)).toBe(line)
  }
  expect(markdownPlainLine('a **bold** word and ***tri***')).toBe('a bold word and tri')
  expect(markdownPlainLine('**foo**bar **baz**')).toBe('**foo**bar baz')
  expect(markdownPlainLine('**/tmp/logs/**')).toBe('/tmp/logs/')
})

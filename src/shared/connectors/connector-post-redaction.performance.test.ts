import { expect, it } from 'vitest'
import { redactPostText } from './connector-post-redaction'

const LENGTH = 200_000
const begin = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')

// A rescan from every possible start takes seconds on these; one pass takes a few milliseconds.
it.each([
  ['eyJ run', 'eyJ'],
  ['letters without dots', 'a'],
  ['dotted eyJ parts', `eyJ${'a'.repeat(20)}.`],
  ['short dotted parts', 'eyJ.'],
  ['underscores', '_'],
  ['Bearer words', 'Bearer '],
  ['key headers', `${begin}\n`],
  ['prose', 'The build passed, and the report is attached. ']
])('reads 200,000 characters of %s in one pass', (_name, part) => {
  const text = part.repeat(Math.ceil(LENGTH / part.length)).slice(0, LENGTH)
  const inputs = [
    text,
    `eyJ${text}`,
    `Bearer ${text}`,
    `eyJ${'a'.repeat(20)}.${'b'.repeat(20)}.${text}`
  ]
  const times = inputs.map((input) => {
    const start = performance.now()
    redactPostText(input)
    return performance.now() - start
  })
  expect(Math.max(...times)).toBeLessThan(100)
})

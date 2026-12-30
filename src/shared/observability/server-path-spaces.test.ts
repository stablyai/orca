import { expect, it } from 'vitest'
import { redactServerPaths } from './server-path-redaction'

it('redacts unquoted profile paths containing spaces before later segments', () => {
  expect(
    redactServerPaths('Saved to C:\\Users\\John Smith\\Documents\\secret.txt now')
  ).toBe('Saved to [redacted:path] now')
  expect(
    redactServerPaths('Saved to /Users/John Smith/Documents/secret.txt now')
  ).toBe('Saved to [redacted:path] now')
})

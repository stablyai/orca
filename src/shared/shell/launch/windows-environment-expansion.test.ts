import { describe, expect, it } from 'vitest'
import { expandWindowsEnvironmentVariables } from './windows-environment-expansion'

describe('expandWindowsEnvironmentVariables', () => {
  // Expected values match ExpandEnvironmentStringsW output on Windows.
  it.each([
    ['C:\\my%20tools;%USERPROFILE%\\bin', 'C:\\my%20tools;C:\\Users\\dev\\bin'],
    ['%%USERPROFILE%%', '%C:\\Users\\dev%']
  ])('keeps an unmatched percent sign literal in %s', (input, expected) => {
    expect(expandWindowsEnvironmentVariables(input, { USERPROFILE: 'C:\\Users\\dev' })).toBe(
      expected
    )
  })

  it('ignores an undefined case-variant key when matching case-insensitively', () => {
    expect(
      expandWindowsEnvironmentVariables('%UserProfile%\\bin', {
        userprofile: undefined,
        USERPROFILE: 'C:\\Users\\dev'
      })
    ).toBe('C:\\Users\\dev\\bin')
  })
})

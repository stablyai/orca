import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { quotePosixDoubleQuotedUnlessPlain } from './shell-argument-quoting'

function shArgument(value: string): string {
  const quoted = quotePosixDoubleQuotedUnlessPlain(value)
  const result = spawnSync('/bin/sh', ['-c', `printf '%s' ${quoted}`], { encoding: 'utf8' })
  expect(result.status, result.stderr).toBe(0)
  return result.stdout
}

describe.skipIf(process.platform === 'win32')('quotePosixDoubleQuotedUnlessPlain', () => {
  it('escapes a backslash a shell would read as a newline continuation', () => {
    const newline = '\n'
    const backslash = '\\'
    const values = [
      `a${backslash}${newline}b`,
      `a${backslash}${newline}b c`,
      `x${backslash}${newline}`,
      `a${backslash}${backslash}${newline}b`
    ]
    for (const value of values) {
      expect(shArgument(value), JSON.stringify(value)).toBe(value)
    }
  })

  it('keeps a backslash before an ordinary character literal', () => {
    const backslash = '\\'
    for (const value of [`a${backslash}b`, `a${backslash}nb`]) {
      expect(shArgument(value), JSON.stringify(value)).toBe(value)
    }
  })
})

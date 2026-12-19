import { describe, expect, it } from 'vitest'
import { isStrictBareRepositoryRefusal } from './strict-bare-repository'

describe('isStrictBareRepositoryRefusal', () => {
  it('matches only the exact single-line safe.bareRepository refusal', () => {
    expect(
      isStrictBareRepositoryRefusal({
        stderr:
          "fatal: cannot use bare repository '/repos/bare.git' (safe.bareRepository is 'explicit')\n"
      })
    ).toBe(true)
    expect(
      isStrictBareRepositoryRefusal({
        stderr:
          "fatal: cannot use bare repository '/repos/bare.git' (safe.bareRepository is 'explicit')\nwarning: extra output\n"
      })
    ).toBe(false)
    expect(isStrictBareRepositoryRefusal({ stderr: 'fatal: not a git repository\n' })).toBe(false)
    expect(isStrictBareRepositoryRefusal(new Error('git failed'))).toBe(false)
  })
})

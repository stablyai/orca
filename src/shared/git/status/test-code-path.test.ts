import { describe, expect, it } from 'vitest'
import { isTestCodePath } from './test-code-path'

describe('isTestCodePath', () => {
  it('counts a Django or unittest tests.py module as test code, not a name that ends in it', () => {
    expect(isTestCodePath('polls/tests.py')).toBe(true)
    expect(isTestCodePath('apps\\billing\\tests.py')).toBe(true)
    expect(isTestCodePath('contests.py')).toBe(false)
  })
})

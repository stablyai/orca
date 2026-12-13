import { describe, expect, it } from 'vitest'
import { GIT_READ_TIMEOUT_MS, gitCommandTimeoutMs } from './git-command-timeout'

describe('gitCommandTimeoutMs', () => {
  it('gives merge-tree the read deadline so a stuck merge is killed', () => {
    expect(gitCommandTimeoutMs(['merge-tree', '--write-tree', 'a', 'b'], undefined)).toBe(
      GIT_READ_TIMEOUT_MS
    )
    expect(gitCommandTimeoutMs(['-c', 'x=y', 'merge-tree', 'a', 'b'], undefined, 50)).toBe(50)
  })

  it('keeps an explicit timeout and leaves writes and network commands unbounded', () => {
    expect(gitCommandTimeoutMs(['merge-tree', 'a', 'b'], 5)).toBe(5)
    expect(gitCommandTimeoutMs(['commit', '-m', 'x'], undefined)).toBeUndefined()
    expect(gitCommandTimeoutMs(['fetch', 'origin'], undefined)).toBeUndefined()
  })
})

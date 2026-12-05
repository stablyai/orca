import { expect, it } from 'vitest'
import { RepoSetBaseRef } from './repo-params'

it('trims the base ref and rejects a blank one like an empty one', () => {
  expect(RepoSetBaseRef.parse({ repo: 'id:r', ref: '  feature/one ' }).ref).toBe('feature/one')
  for (const ref of ['   ', '']) {
    const result = RepoSetBaseRef.safeParse({ repo: 'id:r', ref })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('Missing base ref')
  }
})

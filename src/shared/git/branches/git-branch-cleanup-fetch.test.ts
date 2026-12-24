import { describe, expect, it } from 'vitest'
import { sourceRefForTarget, sourceRefsForTarget } from './git-branch-cleanup-fetch'

describe('sourceRefsForTarget', () => {
  it('inserts a wildcard capture containing $ sequences literally', () => {
    // git check-ref-format accepts this name; String.replace would rewrite $$ to $.
    expect(
      sourceRefsForTarget(['+refs/heads/*:refs/remotes/origin/*'], 'refs/remotes/origin/topic/$$')
    ).toEqual(['refs/heads/topic/$$'])
  })
})

describe('sourceRefForTarget', () => {
  it.each(['+refs/heads/main:refs/remotes/origin/main', '+refs/heads/*:refs/remotes/origin/*'])(
    'rejects an abbreviated competing source for %s',
    (mapping) => {
      const target = 'refs/remotes/origin/main'
      expect(sourceRefForTarget([mapping], target)).toBe('refs/heads/main')
      expect(
        sourceRefForTarget([mapping, '+release:refs/remotes/origin/main'], target)
      ).toBeUndefined()
      expect(
        sourceRefForTarget([mapping, '+refs/heads/release:remotes/origin/main'], target)
      ).toBeUndefined()
      expect(sourceRefForTarget([mapping, '+release:refs/remotes/origin/release'], target)).toBe(
        'refs/heads/main'
      )
      expect(sourceRefForTarget([mapping, '^refs/heads/main'], target)).toBeUndefined()
    }
  )
})

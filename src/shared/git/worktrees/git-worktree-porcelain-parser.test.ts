import { describe, expect, it } from 'vitest'
import { parseWorktreeList } from './git-worktree-porcelain-parser'

const OID = 'a'.repeat(40)

describe('parseWorktreeList branch', () => {
  it('keeps local branches and treats a HEAD on any other ref as detached', () => {
    const output = [
      `worktree /repo\nHEAD ${OID}\nbranch refs/heads/main`,
      `worktree /other-ref\nHEAD ${OID}\nbranch refs/custom/head`,
      `worktree /detached\nHEAD ${OID}\ndetached`
    ].join('\n\n')
    for (const nulDelimited of [false, true]) {
      const parsed = parseWorktreeList(
        nulDelimited ? `${output.replace(/\n\n/g, '\0\0').replace(/\n/g, '\0')}\0\0` : output,
        { nulDelimited }
      )
      expect(parsed.map((worktree) => worktree.branch)).toEqual(['refs/heads/main', '', ''])
    }
  })
})

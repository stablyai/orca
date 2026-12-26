import { describe, expect, it, vi } from 'vitest'
import { resolveWorktreeAddBaseRef } from './base-ref'

describe('resolveWorktreeAddBaseRef', () => {
  it('prefers a local slash-named branch over a same-name remote ref', async () => {
    const refExists = vi.fn(
      async (ref: string) => ref === 'refs/heads/feature/foo' || ref === 'refs/remotes/feature/foo'
    )

    await expect(resolveWorktreeAddBaseRef('feature/foo', refExists)).resolves.toBe(
      'refs/heads/feature/foo'
    )

    expect(refExists).toHaveBeenCalledWith('refs/heads/feature/foo')
  })

  it('falls back to a remote-display ref when no local branch exists', async () => {
    const refExists = vi.fn(async (ref: string) => ref === 'refs/remotes/origin/main')

    await expect(resolveWorktreeAddBaseRef('origin/main', refExists)).resolves.toBe(
      'refs/remotes/origin/main'
    )
  })
})

import { describe, expect, it } from 'vitest'
import {
  resolveSourceControlBaseRef,
  resolveSourceControlCompareBaseRef
} from './source-control-base-ref-resolution'

describe('source control base with a stale local default', () => {
  it('prefers a remote-tracking repo base over a stale local worktree default', () => {
    expect(
      resolveSourceControlBaseRef({
        worktreeBaseRef: 'master',
        repoBaseRef: 'origin/master',
        defaultBaseRef: 'origin/master'
      })
    ).toBe('origin/master')

    expect(
      resolveSourceControlBaseRef({
        worktreeBaseRef: 'refs/heads/master',
        repoBaseRef: null,
        defaultBaseRef: 'origin/master'
      })
    ).toBe('origin/master')
  })

  it('prefers a remote-tracking repo pin over a stale local worktree default when on', () => {
    expect(
      resolveSourceControlCompareBaseRef({
        enabled: true,
        worktreeBaseRef: 'master',
        repoBaseRef: 'origin/master',
        upstreamName: 'origin/feature',
        fallbackBaseRef: 'origin/master'
      })
    ).toBe('origin/master')
  })
})

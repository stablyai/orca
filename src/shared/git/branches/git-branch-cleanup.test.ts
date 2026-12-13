import { describe, expect, it, vi } from 'vitest'
import { getBranchCleanupTargetRefs, type GitBranchCleanupExec } from './git-branch-cleanup'

describe('getBranchCleanupTargetRefs', () => {
  it('resolves non-origin remote HEAD symrefs when origin/HEAD is absent', async () => {
    const runGit: GitBranchCleanupExec = vi.fn(async (argv) => {
      if (argv[0] === 'config') {
        return { stdout: '' }
      }
      if (argv[0] === 'symbolic-ref' && argv.includes('refs/remotes/origin/HEAD')) {
        throw new Error('fatal: ref refs/remotes/origin/HEAD is not a symbolic ref')
      }
      if (argv[0] === 'symbolic-ref' && argv.includes('HEAD')) {
        return { stdout: 'refs/heads/main\n' }
      }
      if (argv[0] === 'for-each-ref' && argv.includes('refs/remotes/')) {
        return {
          stdout: [
            'refs/remotes/gitea/HEAD\0refs/remotes/gitea/main',
            'refs/remotes/team/mirror/HEAD\0refs/remotes/team/mirror/feature',
            'refs/remotes/team/upstream/HEAD\0refs/remotes/team/upstream/trunk'
          ].join('\n')
        }
      }
      return { stdout: '' }
    })

    await expect(getBranchCleanupTargetRefs(runGit, 'feature')).resolves.toEqual([
      'refs/remotes/gitea/main',
      'refs/remotes/team/upstream/trunk',
      'HEAD'
    ])
  })

  it('uses refs/remotes/origin/HEAD without scanning other remotes when present', async () => {
    const calls: string[][] = []
    const runGit: GitBranchCleanupExec = async (argv) => {
      calls.push(argv)
      if (argv[0] === 'symbolic-ref' && argv.includes('refs/remotes/origin/HEAD')) {
        return { stdout: 'refs/remotes/origin/main\n' }
      }
      if (argv[0] === 'symbolic-ref' && argv.includes('HEAD')) {
        return { stdout: 'refs/heads/feature\n' }
      }
      return { stdout: '' }
    }

    await expect(getBranchCleanupTargetRefs(runGit, 'feature')).resolves.toEqual([
      'refs/remotes/origin/main'
    ])
    expect(calls.some((argv) => argv[0] === 'for-each-ref')).toBe(false)
  })
})

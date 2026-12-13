import { describe, expect, it } from 'vitest'
import {
  readDefaultBaseRefViaExec,
  resolveDefaultBaseRefViaExec,
  type GitExec
} from './git-default-base-ref'

function createForEachRefExec(responses: { exact?: string; wildcard?: string }): GitExec {
  return async (argv) => {
    if (argv[0] === 'for-each-ref' && argv.includes('refs/remotes/')) {
      return { stdout: responses.wildcard ?? '' }
    }
    if (argv[0] === 'for-each-ref') {
      return { stdout: responses.exact ?? '' }
    }
    return { stdout: '' }
  }
}

describe('readDefaultBaseRefViaExec', () => {
  it('resolves preferredRemote HEAD symref and main before local branches when origin is absent', async () => {
    const withRemoteHead = createForEachRefExec({
      exact: [
        'refs/heads/main\0',
        'refs/remotes/gitea/HEAD\0refs/remotes/gitea/trunk',
        'refs/remotes/gitea/main\0'
      ].join('\n')
    })
    await expect(
      readDefaultBaseRefViaExec(withRemoteHead, { preferredRemote: 'gitea' })
    ).resolves.toBe('gitea/trunk')

    const withRemoteMainOnly = createForEachRefExec({
      exact: ['refs/heads/main\0', 'refs/remotes/gitea/main\0'].join('\n')
    })
    await expect(
      readDefaultBaseRefViaExec(withRemoteMainOnly, { preferredRemote: 'gitea' })
    ).resolves.toBe('gitea/main')

    const withSlashRemote = createForEachRefExec({
      exact: ['refs/heads/main\0', 'refs/remotes/team/gitea/main\0'].join('\n')
    })
    await expect(
      readDefaultBaseRefViaExec(withSlashRemote, { preferredRemote: 'team/gitea' })
    ).resolves.toBe('team/gitea/main')

    const withAtRemote = createForEachRefExec({
      exact: ['refs/heads/main\0', 'refs/remotes/upstream@work/main\0'].join('\n')
    })
    await expect(
      readDefaultBaseRefViaExec(withAtRemote, { preferredRemote: 'upstream@work' })
    ).resolves.toBe('upstream@work/main')

    const withBraceRemote = createForEachRefExec({
      exact: ['refs/heads/main\0', 'refs/remotes/upstream{work/main\0'].join('\n')
    })
    await expect(
      readDefaultBaseRefViaExec(withBraceRemote, { preferredRemote: 'upstream{work' })
    ).resolves.toBe('upstream{work/main')

    const withBracketRemote = createForEachRefExec({
      exact: ['refs/heads/main\0', 'refs/remotes/upstream]work/main\0'].join('\n')
    })
    await expect(
      readDefaultBaseRefViaExec(withBracketRemote, { preferredRemote: 'upstream]work' })
    ).resolves.toBe('upstream]work/main')
  })

  it('keeps origin priority above preferredRemote', async () => {
    const exec = createForEachRefExec({
      exact: [
        'refs/remotes/aardvark/HEAD\0refs/remotes/aardvark/main',
        'refs/remotes/origin/main\0'
      ].join('\n')
    })
    await expect(readDefaultBaseRefViaExec(exec, { preferredRemote: 'aardvark' })).resolves.toBe(
      'origin/main'
    )
  })

  it('falls back to a unique non-origin remote HEAD symref when preferredRemote is omitted', async () => {
    const uniqueRemote = createForEachRefExec({
      exact: 'refs/heads/main\0',
      wildcard: 'refs/remotes/gitea/HEAD\0refs/remotes/gitea/main\n'
    })
    await expect(readDefaultBaseRefViaExec(uniqueRemote)).resolves.toBe('gitea/main')

    const uniqueSlashRemote = createForEachRefExec({
      exact: 'refs/heads/main\0',
      wildcard: [
        'refs/remotes/team/gitea/HEAD\0refs/remotes/team/gitea/trunk',
        'refs/remotes/team/gitea/trunk\0'
      ].join('\n')
    })
    await expect(readDefaultBaseRefViaExec(uniqueSlashRemote)).resolves.toBe('team/gitea/trunk')

    const ambiguousRemotes = createForEachRefExec({
      exact: 'refs/heads/main\0',
      wildcard: [
        'refs/remotes/gitea/HEAD\0refs/remotes/gitea/main',
        'refs/remotes/upstream/HEAD\0refs/remotes/upstream/main'
      ].join('\n')
    })
    await expect(readDefaultBaseRefViaExec(ambiguousRemotes)).resolves.toBe('main')
  })

  it('forwards preferredRemote and returns null on exec failure in resolveDefaultBaseRefViaExec', async () => {
    const okExec = createForEachRefExec({
      exact: 'refs/remotes/gitea/master\0'
    })
    await expect(resolveDefaultBaseRefViaExec(okExec, { preferredRemote: 'gitea' })).resolves.toBe(
      'gitea/master'
    )

    const failingExec: GitExec = async () => {
      throw new Error('git failed')
    }
    await expect(
      resolveDefaultBaseRefViaExec(failingExec, { preferredRemote: 'gitea' })
    ).resolves.toBeNull()
  })
})

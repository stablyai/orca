import { describe, expect, it } from 'vitest'
import { syncForkDefaultBranch, type GitForkSyncRunner } from './git-fork-sync'

const ORIGIN_OID = 'a'.repeat(40)
const UPSTREAM_OID = 'b'.repeat(40)

function forkRunner(remoteUrls: Record<string, string>): {
  runGit: GitForkSyncRunner
  pushes: string[][]
  urlReads: string[]
} {
  const pushes: string[][] = []
  const urlReads: string[] = []
  const runGit: GitForkSyncRunner = async (args) => {
    const [command, ...rest] = args
    if (command === 'remote' && rest.length === 0) {
      return { stdout: Object.keys(remoteUrls).join('\n') }
    }
    if (command === 'remote' && rest[0] === 'get-url') {
      urlReads.push(rest[1] ?? '')
      const url = remoteUrls[rest[1] ?? '']
      if (!url) {
        throw new Error(`No such remote '${rest[1]}'`)
      }
      return { stdout: `${url}\n` }
    }
    if (command === 'ls-remote') {
      return { stdout: 'ref: refs/heads/main\tHEAD\n' }
    }
    if (command === 'rev-parse') {
      return {
        stdout: `${rest[1]?.startsWith('refs/remotes/origin/') ? ORIGIN_OID : UPSTREAM_OID}\n`
      }
    }
    if (command === 'rev-list') {
      return { stdout: '0\t3\n' }
    }
    if (command === 'push') {
      pushes.push(args)
    }
    return { stdout: '' }
  }
  return { runGit, pushes, urlReads }
}

describe('syncForkDefaultBranch', () => {
  it('syncs a fork whose upstream remote matches the saved parent', async () => {
    const { runGit, pushes, urlReads } = forkRunner({
      origin: 'https://github.com/fork-owner/orca.git',
      upstream: 'git@github.com:stablyai/orca.git'
    })

    const result = await syncForkDefaultBranch(runGit, {
      expectedUpstream: { owner: 'StablyAI', repo: 'orca' }
    })

    expect(result).toMatchObject({ status: 'synced', branchName: 'main', behind: 3 })
    expect(pushes).toEqual([['push', 'origin', `${UPSTREAM_OID}:refs/heads/main`]])
    expect(urlReads).toEqual(['upstream'])
  })

  it('syncs a fork whose saved upstream is its own project identity when GitHub confirms the parent', async () => {
    // A fork linked as its own project saves the fork itself as repo.upstream (#55938).
    const { runGit, pushes } = forkRunner({
      origin: 'https://github.com/Fork-Owner/orca.git',
      upstream: 'https://github.com/stablyai/orca.git'
    })
    const lookedUp: string[] = []

    const result = await syncForkDefaultBranch(runGit, {
      expectedUpstream: { owner: 'fork-owner', repo: 'orca' },
      resolveForkParent: async (originPath) => {
        lookedUp.push(originPath)
        return { owner: 'StablyAI', repo: 'orca' }
      }
    })

    expect(result).toMatchObject({ status: 'synced', branchName: 'main', behind: 3 })
    expect(pushes).toEqual([['push', 'origin', `${UPSTREAM_OID}:refs/heads/main`]])
    expect(lookedUp).toEqual(['fork-owner/orca'])
  })

  it('blocks a fork saved as its own project when upstream is a non-parent GitHub repo', async () => {
    const { runGit, pushes } = forkRunner({
      origin: 'https://github.com/Fork-Owner/orca.git',
      upstream: 'https://github.com/someone-else/orca.git'
    })

    const result = await syncForkDefaultBranch(runGit, {
      expectedUpstream: { owner: 'fork-owner', repo: 'orca' },
      resolveForkParent: async () => ({ owner: 'stablyai', repo: 'orca' })
    })

    expect(result).toMatchObject({ status: 'blocked', reason: 'upstream-mismatch' })
    expect(pushes).toEqual([])
  })

  it('fails closed when saved upstream is origin and parent verification is missing or returns null', async () => {
    const { runGit, pushes } = forkRunner({
      origin: 'https://github.com/Fork-Owner/orca.git',
      upstream: 'https://github.com/stablyai/orca.git'
    })

    const withoutResolver = await syncForkDefaultBranch(runGit, {
      expectedUpstream: { owner: 'fork-owner', repo: 'orca' }
    })
    expect(withoutResolver).toMatchObject({ status: 'blocked', reason: 'upstream-mismatch' })

    const withNullParent = await syncForkDefaultBranch(runGit, {
      expectedUpstream: { owner: 'fork-owner', repo: 'orca' },
      resolveForkParent: async () => null
    })
    expect(withNullParent).toMatchObject({ status: 'blocked', reason: 'upstream-mismatch' })
    expect(pushes).toEqual([])
  })

  it.each(['/srv/mirrors/orca.git', 'https://gitlab.com/someone/orca.git'])(
    'blocks a fork saved as its own project when upstream %s is not a GitHub repo',
    async (upstream) => {
      const { runGit, pushes } = forkRunner({
        origin: 'https://github.com/Fork-Owner/orca.git',
        upstream
      })

      const result = await syncForkDefaultBranch(runGit, {
        expectedUpstream: { owner: 'fork-owner', repo: 'orca' },
        resolveForkParent: async () => ({ owner: 'stablyai', repo: 'orca' })
      })

      expect(result).toMatchObject({ status: 'blocked', reason: 'upstream-mismatch' })
      expect(pushes).toEqual([])
    }
  )

  it('blocks when the upstream remote is neither the saved parent nor origin', async () => {
    const { runGit, pushes } = forkRunner({
      origin: 'git@github.com:fork-owner/orca.git',
      upstream: 'https://github.com/someone-else/orca.git'
    })

    const result = await syncForkDefaultBranch(runGit, {
      expectedUpstream: { owner: 'stablyai', repo: 'orca' }
    })

    expect(result).toMatchObject({ status: 'blocked', reason: 'upstream-mismatch' })
    expect(pushes).toEqual([])
  })
})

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
    if (command === 'remote' && (rest.length === 0 || rest[0] === '-v')) {
      return {
        stdout:
          rest[0] === '-v'
            ? Object.entries(remoteUrls)
                .map(([name, url]) => `${name}\t${url} (fetch)`)
                .join('\n')
            : Object.keys(remoteUrls).join('\n')
      }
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

// ~/.ssh/config HostName per alias, as `ssh -G` reports it; HTTPS remotes never resolve.
const SSH_HOSTNAMES: Record<string, string> = {
  'ghe-work': 'ghes.example.test',
  'ghe-other': 'other.example.test',
  'github-work': 'github.com',
  'ghes.example.test': 'ghes.example.test',
  'gitlab.com': 'gitlab.com'
}
const sshConfig = async (remoteUrl: string): Promise<string | null> => {
  const host = /^(?:ssh:\/\/)?git@([^:/]+)/.exec(remoteUrl)?.[1]
  return (host && SSH_HOSTNAMES[host]) ?? null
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
    expect(pushes).toEqual([
      ['push', '--end-of-options', 'origin', `${UPSTREAM_OID}:refs/heads/main`]
    ])
    expect(urlReads).toEqual([])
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
    expect(pushes).toEqual([
      ['push', '--end-of-options', 'origin', `${UPSTREAM_OID}:refs/heads/main`]
    ])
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

  it.each([
    [
      'https://ghes.example.test/me/orca',
      'https://GHES.example.test/stablyai/orca.git/',
      'ghes.example.test'
    ],
    // gh records the API port while SSH remotes omit it.
    [
      'https://ghes.example.test/me/orca',
      'git@ghes.example.test:StablyAI/orca',
      'ghes.example.test:8443'
    ],
    [
      'git@ghes.example.test:me/orca',
      'ssh://git@ghes.example.test:2222/stablyai/orca.git',
      'ghes.example.test'
    ],
    // Saved hosts are resolved; an SSH config alias matches through the HostName it expands to.
    ['https://ghes.example.test/me/orca', 'git@ghe-work:stablyai/orca.git', 'ghes.example.test'],
    ['git@ghe-work:me/orca', 'git@ghe-work:stablyai/orca.git', 'ghes.example.test'],
    ['ssh://git@github-work/me/orca', 'ssh://git@github-work/stablyai/orca.git', 'github.com'],
    // The SSH alias on origin does not affect an upstream on the saved host.
    ['git@github-work:me/orca', 'https://github.com/stablyai/orca.git', 'github.com'],
    ['https://github.com/me/orca', 'https://github.com/StablyAI/Orca.GIT', 'github.com']
  ])('syncs origin %s with upstream %s on saved host %s', async (origin, upstream, host) => {
    const { runGit, pushes } = forkRunner({ origin, upstream })

    const result = await syncForkDefaultBranch(runGit, {
      expectedUpstream: { owner: 'stablyai', repo: 'orca', host },
      resolveSshHost: sshConfig
    })

    expect(result).toMatchObject({ status: 'synced', branchName: 'main', behind: 3 })
    expect(pushes).toEqual([
      ['push', '--end-of-options', 'origin', `${UPSTREAM_OID}:refs/heads/main`]
    ])
  })

  it.each([
    [
      'https://ghes.example.test/me/orca',
      'https://github.com/stablyai/orca.git',
      { host: 'ghes.example.test' }
    ],
    ['https://github.com/me/orca', 'https://ghes.example.test/stablyai/orca.git', {}],
    ['git@gitlab.com:me/orca', 'git@gitlab.com:stablyai/orca.git', { host: 'github.com' }],
    ['git@ghe-other:me/orca', 'git@ghe-work:stablyai/orca.git', { host: 'github.com' }],
    // HTTPS never reads ~/.ssh/config, so its host is a real DNS name.
    ['git@ghe-work:me/orca', 'https://ghe-work/stablyai/orca.git', { host: 'ghes.example.test' }],
    // Hostless saves predate Enterprise tracking and still never match another server or forge.
    ['https://ghes.example.test/me/orca', 'https://other.example.test/stablyai/orca.git', {}],
    ['git@gitlab.com:me/orca', 'git@gitlab.com:stablyai/orca.git', {}],
    ['https://bitbucket.org/me/orca', 'https://bitbucket.org/stablyai/orca.git', {}]
  ])('blocks origin %s with upstream %s for saved %o', async (origin, upstream, saved) => {
    const { runGit, pushes } = forkRunner({ origin, upstream })

    const result = await syncForkDefaultBranch(runGit, {
      expectedUpstream: { owner: 'stablyai', repo: 'orca', ...saved },
      resolveSshHost: sshConfig
    })

    expect(result).toMatchObject({ status: 'blocked', reason: 'upstream-mismatch' })
    expect(pushes).toEqual([])
  })

  it.each([
    ['https://ghes.example.test/me/orca', 'https://ghes.example.test/stablyai/orca.git', {}],
    ['git@ghe-work:me/orca', 'https://ghes.example.test/stablyai/orca.git', {}],
    ['https://ghes.example.test/me/orca', 'git@ghe-work:stablyai/orca.git', {}],
    // A saved host goes stale when the repo migrates servers.
    [
      'https://github.com/me/orca',
      'git@github.com:stablyai/orca.git',
      { host: 'ghes.example.test' }
    ],
    ['git@ghe-other:me/orca', 'git@ghe-other:stablyai/orca.git', { host: 'ghes.example.test' }],
    [
      'git@ghes.example.test:me/orca',
      'https://ghes.example.test/stablyai/orca.git',
      { host: 'github.com' }
    ]
  ])(
    'syncs origin %s and upstream %s on the same server for saved %o',
    async (origin, upstream, saved) => {
      const { runGit, pushes } = forkRunner({ origin, upstream })

      const result = await syncForkDefaultBranch(runGit, {
        expectedUpstream: { owner: 'stablyai', repo: 'orca', ...saved },
        resolveSshHost: sshConfig
      })

      expect(result).toMatchObject({ status: 'synced', branchName: 'main', behind: 3 })
      expect(pushes).toHaveLength(1)
    }
  )

  it.each([
    [
      'git@ghes.example.test:me/orca',
      'https://ghes.example.test/stablyai/orca.git',
      'ghes.example.test',
      'synced'
    ],
    ['git@ghe-work:me/orca', 'git@ghe-work:stablyai/orca.git', 'ghes.example.test', 'synced'],
    [
      'git@ghes.example.test:me/orca',
      'https://ghes.example.test/stablyai/orca.git',
      'github.com',
      'blocked'
    ]
  ])(
    'checks the resolved parent host of a fork saved as its own project (origin %s, upstream %s, parent on %s)',
    async (origin, upstream, parentHost, status) => {
      const { runGit, pushes } = forkRunner({ origin, upstream })

      const result = await syncForkDefaultBranch(runGit, {
        expectedUpstream: { owner: 'me', repo: 'orca', host: 'ghes.example.test' },
        resolveForkParent: async () => ({ owner: 'StablyAI', repo: 'orca', host: parentHost }),
        resolveSshHost: sshConfig
      })

      expect(result.status).toBe(status)
      expect(pushes).toHaveLength(status === 'synced' ? 1 : 0)
    }
  )
})

import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { createForkLayout } from './fork-layout-real-git.test-fixture'
import { resolveConfiguredGitPushTarget } from './git-push-target-resolution'

describe('resolveConfiguredGitPushTarget against real Git', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  const rows: {
    name: string
    setup: (git: (...args: string[]) => string) => void
    expected: { remote: string; refspec: string } | null
  }[] = [
    {
      name: 'does not publish a branch cut from upstream/main into upstream main',
      setup: (git) => git('switch', '--quiet', '-c', 'feat', 'upstream/main'),
      expected: null
    },
    {
      name: 'reads the default branch from origin when upstream has no HEAD',
      setup: (git) => {
        git('remote', 'set-head', 'upstream', '--delete')
        git('switch', '--quiet', '-c', 'feat', 'upstream/main')
      },
      expected: null
    },
    {
      name: 'does not publish a branch cut from origin/main into origin main',
      setup: (git) => git('switch', '--quiet', '-c', 'feat', 'origin/main'),
      expected: null
    },
    {
      name: 'still pushes a review branch to the differently named branch it tracks',
      setup: (git) => git('switch', '--quiet', '-c', 'pr-123', 'contributor/feature'),
      expected: { remote: 'contributor', refspec: 'HEAD:feature' }
    },
    {
      name: 'still pushes a review branch whose recorded base differs from the default it tracks',
      setup: (git) => {
        git('switch', '--quiet', '-c', 'pr-123', 'contributor/main')
        git('config', 'branch.pr-123.base', 'origin/main')
      },
      expected: { remote: 'contributor', refspec: 'HEAD:main' }
    },
    {
      name: 'still pushes a branch to the same name on upstream',
      setup: (git) => {
        git('switch', '--quiet', '-c', 'feat', 'upstream/main')
        git('push', '--quiet', 'upstream', 'feat')
        git('branch', '--quiet', '--set-upstream-to', 'upstream/feat')
      },
      expected: { remote: 'upstream', refspec: 'HEAD:feat' }
    },
    {
      name: 'still pushes main to upstream main when the names match',
      setup: (git) => git('branch', '--quiet', '--set-upstream-to', 'upstream/main'),
      expected: { remote: 'upstream', refspec: 'HEAD:main' }
    },
    {
      name: 'keeps refusing when the recorded base is the tracked branch',
      setup: (git) => {
        git('switch', '--quiet', '-c', 'feat', 'upstream/main')
        git('config', 'branch.feat.base', 'upstream/main')
      },
      expected: null
    }
  ]

  it.each(rows)('$name', async ({ setup, expected }) => {
    const { git, runGit } = createForkLayout(tempPaths)
    setup(git)

    await expect(resolveConfiguredGitPushTarget(runGit)).resolves.toEqual(expected)
  })
})

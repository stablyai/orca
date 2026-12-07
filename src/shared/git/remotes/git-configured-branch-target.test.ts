import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { createForkLayout } from './fork-layout-real-git.test-fixture'
import { hasConfiguredBranchPushTarget } from './git-configured-branch-target'

describe('hasConfiguredBranchPushTarget against real Git', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  const rows: {
    name: string
    setup: (git: (...args: string[]) => string) => void
    expected: boolean
  }[] = [
    {
      name: 'offers no push target for a branch cut from upstream/main',
      setup: (git) => git('switch', '--quiet', '-c', 'feat', 'upstream/main'),
      expected: false
    },
    {
      name: 'reads the default branch from origin when upstream has no HEAD',
      setup: (git) => {
        git('remote', 'set-head', 'upstream', '--delete')
        git('switch', '--quiet', '-c', 'feat', 'upstream/main')
      },
      expected: false
    },
    {
      name: 'keeps the push target of a review branch that tracks another name',
      setup: (git) => git('switch', '--quiet', '-c', 'pr-123', 'contributor/feature'),
      expected: true
    },
    {
      name: 'keeps the push target of a review branch whose recorded base differs from its default',
      setup: (git) => {
        git('switch', '--quiet', '-c', 'pr-123', 'contributor/main')
        git('config', 'branch.pr-123.base', 'origin/main')
      },
      expected: true
    },
    {
      name: 'keeps the push target when the names match',
      setup: (git) => git('branch', '--quiet', '--set-upstream-to', 'upstream/main'),
      expected: true
    }
  ]

  it.each(rows)('$name', async ({ setup, expected }) => {
    const { git, runGit } = createForkLayout(tempPaths)
    setup(git)
    const branch = git('branch', '--show-current').trim()

    await expect(hasConfiguredBranchPushTarget(runGit, branch)).resolves.toBe(expected)
  })
})

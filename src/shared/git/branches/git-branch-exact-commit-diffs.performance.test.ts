// Perf contract (#67116): the exact twin-diff proof yields between commits and every 64 KiB of a
// commit, so main-process slices stay small at any listing size.
import { describe, expect, it, vi } from 'vitest'
import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { branchOnlyCommitsLandExactly } from './git-branch-exact-commit-diffs'

const yields = vi.hoisted(() => ({ count: 0 }))

vi.mock('../../concurrency/event-loop-yield', () => ({
  yieldToEventLoop: () => {
    yields.count += 1
    return new Promise<void>((resolve) => setImmediate(resolve))
  }
}))

const oid = (side: 'a' | 'b', index: number) => `${side}${index.toString(16).padStart(39, '0')}`

// Every changed line is 64 bytes, so a 64 KiB slice holds about 1024 of them.
const lockfileDiff = (changedLines: number) => {
  const lines = Array.from({ length: changedLines }, (_, at) => {
    const integrity = at.toString(16).padStart(26, '0')
    return `${at % 2 === 0 ? '-' : '+'}    resolution: {integrity: sha512-${integrity}}`
  })
  return `diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml
index 1111111..2222222 100644
--- a/pnpm-lock.yaml
+++ b/pnpm-lock.yaml
@@ -1,${changedLines / 2} +1,${changedLines / 2} @@
${lines.join('\n')}
`
}

const smallDiff = (index: number) => `diff --git a/file-${index}.txt b/file-${index}.txt
index 1111111..2222222 100644
--- a/file-${index}.txt
+++ b/file-${index}.txt
@@ -1 +1 @@
-old ${index}
+new ${index}
`

function landedBranch(lockfileLines: number, smallCommits: number) {
  const diffs = [
    lockfileDiff(lockfileLines),
    ...Array.from({ length: smallCommits }, (_, at) => smallDiff(at))
  ]
  const branch = diffs.map((_, at) => oid('b', at))
  const target = diffs.map((_, at) => oid('a', at))
  const listing = [...branch, ...target]
    .map((commit, at) => `commit ${commit}\n\n${diffs[at % diffs.length]}`)
    .join('\n')
  const runGit: GitBranchCleanupExec = async (args) => {
    if (args[0] === 'log') {
      return { stdout: listing }
    }
    if (args.includes('--cherry-mark')) {
      const side = args.includes('--right-only') ? branch : target
      return { stdout: side.map((commit) => `=${commit}`).join('\n') }
    }
    return { stdout: branch.join('\n') }
  }
  return { runGit, listingBytes: listing.length }
}

describe('exact twin-diff proof on large listings', () => {
  it.each([
    // 1 MiB of lockfile per side: 16 slices each, plus one per small commit.
    [16 * 1024, 20, 2 * (16 + 20)],
    // 4 MiB per side: four times the slices for four times the bytes, never one long step.
    [64 * 1024, 20, 2 * (64 + 20)]
  ])(
    'yields every 64 KiB and between commits for a %i-line lockfile pick',
    async (lockfileLines, smallCommits, expectedYields) => {
      const { runGit, listingBytes } = landedBranch(lockfileLines, smallCommits)
      expect(listingBytes).toBeGreaterThan(lockfileLines * 64 * 2)
      yields.count = 0

      await expect(branchOnlyCommitsLandExactly(runGit, 'target', 'branch')).resolves.toBe(true)

      expect(yields.count).toBe(expectedYields)
    }
  )
})

import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { exitedWithCode1 } from './git-optional-stdout'

const TEXT_DRIVER = 'git merge-file -q %A %O %B'
const UNION_KEY = 'merge.union.driver'
// Union can put back a line the branch removed, so only a branch side that just adds lines may use it.
// Comparing blobs keeps a clean filter from hiding a removed line; -w stores the empty base of a file both sides added.
const ADDITIONS_ONLY_UNION_DRIVER =
  'u=; o=$(git hash-object -w --no-filters %O %B) && set -- $(git diff --no-ext-diff --numstat $o) && ' +
  'case $1:$2 in [1-9]*:0) u=--union ;; esac; git merge-file -q $u %A %O %B'

/**
 * Global args that keep merge drivers from hiding a branch's edit; throws when the drivers cannot be read or overridden.
 * A configured driver such as `merge=ours` drops the branch's edit, so unmerged work looks landed.
 */
export async function readTextMergeDriverArgs(runGit: GitBranchCleanupExec): Promise<string[]> {
  const { stdout } = await runGit([
    'config',
    '--null',
    '--name-only',
    '--get-regexp',
    // Filtered below: `.` in a longer pattern does not match a non-UTF-8 byte in a driver name.
    String.raw`^merge\.`
  ]).catch((error: unknown) => {
    // Only exit 1 means no driver is configured.
    if (exitedWithCode1(error)) {
      return { stdout: '' }
    }
    throw error
  })
  // Git has union built in, so no config lists it.
  const configured = stdout.split('\0').filter((key) => key.endsWith('.driver'))
  const keys = [...new Set([...configured, UNION_KEY])]
  // `-c` ends the key at its first `=`, and a non-UTF-8 name decodes to a different key.
  if (keys.some((key) => /[=\uFFFD]/.test(key))) {
    throw new Error('A configured merge driver cannot be overridden')
  }
  return keys.flatMap((key) => [
    '-c',
    `${key}=${key === UNION_KEY ? ADDITIONS_ONLY_UNION_DRIVER : TEXT_DRIVER}`
  ])
}

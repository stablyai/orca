import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { readOptionalGitRawStdout } from './git-optional-stdout'

/**
 * Global args that make Git merge every file as text, and throws when a driver cannot be overridden.
 * A configured driver such as `merge=ours` drops the branch's edit, so unmerged work looks landed.
 */
export async function readTextMergeDriverArgs(runGit: GitBranchCleanupExec): Promise<string[]> {
  const configured = await readOptionalGitRawStdout(runGit, [
    'config',
    '--null',
    '--name-only',
    '--get-regexp',
    String.raw`^merge\..*\.driver$`
  ])
  const keys = [...new Set(configured?.split('\0').filter(Boolean))]
  // `-c` ends the key at its first `=`.
  if (keys.some((key) => key.includes('='))) {
    throw new Error('A configured merge driver cannot be overridden')
  }
  return keys.flatMap((key) => ['-c', `${key}=git merge-file -q %A %O %B`])
}

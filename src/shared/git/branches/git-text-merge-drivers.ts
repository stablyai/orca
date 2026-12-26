import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { exitedWithCode1 } from './git-optional-stdout'

/**
 * Global args that make Git merge every file as text; throws when the drivers cannot be read or overridden.
 * A configured driver such as `merge=ours` drops the branch's edit, so unmerged work looks landed.
 */
export async function readTextMergeDriverArgs(runGit: GitBranchCleanupExec): Promise<string[]> {
  const { stdout } = await runGit([
    'config',
    '--null',
    '--name-only',
    '--get-regexp',
    String.raw`^merge\..*\.driver$`
  ]).catch((error: unknown) => {
    // Only exit 1 means no driver is configured.
    if (exitedWithCode1(error)) {
      return { stdout: '' }
    }
    throw error
  })
  const keys = [...new Set(stdout.split('\0').filter(Boolean))]
  // `-c` ends the key at its first `=`.
  if (keys.some((key) => key.includes('='))) {
    throw new Error('A configured merge driver cannot be overridden')
  }
  return keys.flatMap((key) => ['-c', `${key}=git merge-file -q %A %O %B`])
}

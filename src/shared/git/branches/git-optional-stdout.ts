import type { GitBranchCleanupExec, GitBranchCleanupExecOptions } from './git-branch-cleanup'

export function exitedWithCode1(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 1
}

export async function readOptionalGitStdout(
  runGit: GitBranchCleanupExec,
  argv: string[],
  options?: GitBranchCleanupExecOptions
): Promise<string | null> {
  try {
    const { stdout } = await runGit(argv, options)
    return stdout.trim() || null
  } catch {
    return null
  }
}

export async function readOptionalGitRawStdout(
  runGit: GitBranchCleanupExec,
  argv: string[],
  options?: GitBranchCleanupExecOptions
): Promise<string | null> {
  try {
    const { stdout } = await runGit(argv, options)
    return stdout || null
  } catch {
    return null
  }
}

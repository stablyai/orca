import { trimGitSpace } from './git-ref-text'

type GitStdoutRunner = (args: string[]) => Promise<{ stdout: string }>

function branchNameFromHeadRef(stdout: string): string | null {
  const ref = trimGitSpace(stdout)
  const prefix = 'refs/heads/'
  return ref.startsWith(prefix) ? ref.slice(prefix.length) || null : null
}

export async function getGitCurrentBranchName(runGit: GitStdoutRunner): Promise<string | null> {
  try {
    const { stdout } = await runGit(['symbolic-ref', '--quiet', 'HEAD'])
    return branchNameFromHeadRef(stdout)
  } catch {
    return null
  }
}

// Null only when HEAD is detached; git errors propagate, unlike getGitCurrentBranchName.
export async function getGitCurrentBranchNameStrict(
  runGit: GitStdoutRunner
): Promise<string | null> {
  // Prints refs/heads/<branch> even beside a same-named tag, and "HEAD" when detached.
  const { stdout } = await runGit(['rev-parse', '--symbolic-full-name', 'HEAD'])
  return branchNameFromHeadRef(stdout)
}

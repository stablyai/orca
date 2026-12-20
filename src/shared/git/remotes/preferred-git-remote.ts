import { getGitConfigValue } from './git-configured-branch-target'
import { getGitCurrentBranchName } from '../refs/git-current-branch'

type GitStdoutRunner = (args: string[]) => Promise<{ stdout: string }>

// Fetch fork PR/MR heads from hosting origin; otherwise accept only a lone remote rather than guessing a contributor fork.
export function pickPreferredGitRemote(remotes: readonly string[]): string {
  const cleaned = remotes.map((line) => line.trim()).filter(Boolean)
  if (cleaned.includes('origin')) {
    return 'origin'
  }
  if (cleaned.length === 1) {
    return cleaned[0]!
  }
  if (cleaned.length === 0) {
    throw new Error('Repo has no configured git remotes.')
  }
  throw new Error(`Repo has multiple remotes (${cleaned.join(', ')}) and no default is configured.`)
}

async function readRecordedBaseRemote(
  runGit: GitStdoutRunner,
  remotes: readonly string[]
): Promise<string | undefined> {
  const branch = await getGitCurrentBranchName(runGit)
  const baseRef = branch ? await getGitConfigValue(runGit, `branch.${branch}.base`) : null
  const shortRef = baseRef?.replace(/^refs\/remotes\//, '')
  // Longest match first so remote names containing slashes win over their prefixes.
  return remotes
    .filter((remote) => shortRef?.startsWith(`${remote}/`))
    .sort((left, right) => right.length - left.length)[0]
}

/** First-publish remote with no push remote configured: origin, the sole remote, else the worktree base's remote. */
export async function resolveFirstPublishRemote(runGit: GitStdoutRunner): Promise<string> {
  const remotes = (await runGit(['remote'])).stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (remotes.length < 2 || remotes.includes('origin')) {
    return pickPreferredGitRemote(remotes)
  }
  const baseRemote = await readRecordedBaseRemote(runGit, remotes)
  if (baseRemote) {
    return baseRemote
  }
  throw new Error(
    `Repo has multiple remotes (${remotes.join(', ')}) and no default is configured. Run \`git config remote.pushDefault <remote>\` to choose one.`
  )
}

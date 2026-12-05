import { iterateProcessOutputLines } from '../../process-observation/process-output-field-scanner'
import { isSafeGitRefName } from '../status/git-status-upstream-ref'

export const DEFAULT_BASE_REF_PROBES: readonly { ref: string; returnAs: string }[] = [
  { ref: 'refs/remotes/origin/main', returnAs: 'origin/main' },
  { ref: 'refs/remotes/origin/master', returnAs: 'origin/master' },
  { ref: 'refs/heads/main', returnAs: 'main' },
  { ref: 'refs/heads/master', returnAs: 'master' }
]

export type GitExec = (argv: string[]) => Promise<{ stdout: string }>

export type DefaultBaseRefOptions = {
  allowLocalBranchFallback?: boolean
}

async function readLocalBranchFallback(exec: GitExec): Promise<string | null> {
  const { stdout: remotes } = await exec(['remote'])
  if (remotes.trim()) {
    return null
  }

  const [{ stdout: configured }, { stdout: current }] = await Promise.all([
    exec(['config', '--default=', '--get', 'init.defaultBranch']),
    exec(['branch', '--show-current'])
  ])
  const candidates = [configured, current]
    .map((branch) => `refs/heads/${branch.replace(/\r?\n$/, '')}`)
    .filter(isSafeGitRefName)
  if (candidates.length === 0) {
    return null
  }

  // Match exact local refs, including nested branch names, without treating a tag as a base.
  const patterns = candidates.map((ref) => `[r]${ref.slice(1)}`)
  const { stdout } = await exec(['for-each-ref', '--format=%(refname)', ...new Set(patterns)])
  const existingRefs = new Set(iterateProcessOutputLines(stdout))
  return candidates.find((ref) => existingRefs.has(ref)) ?? null
}

/** Resolve the same default-base ordering through a host-owned Git executor; a failed read rejects. */
export async function readDefaultBaseRefViaExec(
  exec: GitExec,
  options: DefaultBaseRefOptions = {}
): Promise<string | null> {
  const originHeadRef = 'refs/remotes/origin/HEAD'
  const refs = [originHeadRef, ...DEFAULT_BASE_REF_PROBES.map(({ ref }) => ref)]
  // A character class forces exact matching instead of including descendants such as main/topic.
  const patterns = refs.map((ref) => `${ref.slice(0, -1)}[${ref.slice(-1)}]`)
  const { stdout } = await exec(['for-each-ref', '--format=%(refname)%00%(symref)', ...patterns])
  const presentRefs = new Set<string>()
  for (const line of iterateProcessOutputLines(stdout)) {
    const separator = line.indexOf('\0')
    if (separator === -1) {
      continue
    }
    const ref = line.slice(0, separator)
    const target = line.slice(separator + 1)
    if (ref === originHeadRef && target) {
      return target.replace(/^refs\/remotes\//, '')
    }
    presentRefs.add(ref)
  }
  const defaultBase = DEFAULT_BASE_REF_PROBES.find(({ ref }) => presentRefs.has(ref))?.returnAs
  return defaultBase ?? (options.allowLocalBranchFallback ? readLocalBranchFallback(exec) : null)
}

/** Like readDefaultBaseRefViaExec, but a failed read counts as no default base. */
export async function resolveDefaultBaseRefViaExec(
  exec: GitExec,
  options?: DefaultBaseRefOptions
): Promise<string | null> {
  try {
    return await readDefaultBaseRefViaExec(exec, options)
  } catch {
    return null
  }
}

/** Branch a remote's `refs/remotes/<remote>/HEAD` points at, or null when git never recorded it. */
export async function resolveRemoteHeadBranchViaExec(
  exec: GitExec,
  remoteName: string
): Promise<string | null> {
  const headRef = `refs/remotes/${remoteName}/HEAD`
  const branchPrefix = `refs/remotes/${remoteName}/`
  try {
    const { stdout } = await exec([
      'for-each-ref',
      '--format=%(refname)%00%(symref)',
      `${headRef.slice(0, -1)}[${headRef.slice(-1)}]`
    ])
    for (const line of iterateProcessOutputLines(stdout)) {
      const [ref, target] = line.split('\0')
      if (ref === headRef && target?.startsWith(branchPrefix)) {
        return target.slice(branchPrefix.length)
      }
    }
    return null
  } catch {
    return null
  }
}

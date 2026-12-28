import { iterateProcessOutputLines } from '../../process-observation/process-output-field-scanner'
import { readGitConfigSnapshot } from '../commands/git-config-snapshot-runner'

export const DEFAULT_BASE_REF_PROBES: readonly { ref: string; returnAs: string }[] = [
  { ref: 'refs/remotes/origin/main', returnAs: 'origin/main' },
  { ref: 'refs/remotes/origin/master', returnAs: 'origin/master' },
  { ref: 'refs/heads/main', returnAs: 'main' },
  { ref: 'refs/heads/master', returnAs: 'master' }
]

export type GitExec = (argv: string[]) => Promise<{ stdout: string }>

/** Resolve the same default-base ordering through a host-owned Git executor; a failed read rejects. */
export async function readDefaultBaseRefViaExec(exec: GitExec): Promise<string | null> {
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
  return (
    DEFAULT_BASE_REF_PROBES.find(({ ref }) => presentRefs.has(ref))?.returnAs ??
    readRemotelessDefaultBranchViaExec(exec)
  )
}

/**
 * With no remote, the repo's own default: init.defaultBranch if that branch exists, else HEAD's branch.
 * HEAD is the cwd's worktree, so run this from the primary checkout, not a linked worktree.
 * Qualified because clients read a bare name other than main/master as a remote ref.
 */
async function readRemotelessDefaultBranchViaExec(exec: GitExec): Promise<string | null> {
  const config = await readGitConfigSnapshot(exec)
  for (const key of config.keys()) {
    if (/^remote\..+\.url$/.test(key)) {
      return null
    }
  }
  const initDefaultBranch = config.get('init.defaultbranch')?.at(-1)
  const initDefaultRef = initDefaultBranch ? `refs/heads/${initDefaultBranch}` : null
  const headSymbolicRef = await exec(['symbolic-ref', '--quiet', 'HEAD'])
    .then(({ stdout }) => stdout.trim())
    .catch(() => '')
  const candidateHeadRef = headSymbolicRef.startsWith('refs/heads/') ? headSymbolicRef : null
  const candidates = [
    ...(initDefaultRef ? [initDefaultRef] : []),
    ...(candidateHeadRef && candidateHeadRef !== initDefaultRef ? [candidateHeadRef] : [])
  ]
  if (candidates.length === 0) {
    return null
  }
  const patterns = candidates.map(
    (ref) => `refs/head[s]/${ref.slice('refs/heads/'.length).replace(/([*?[\]\\])/g, '\\$1')}`
  )
  const { stdout } = await exec(['for-each-ref', '--format=%(refname)', ...patterns])
  const present = new Set(Array.from(iterateProcessOutputLines(stdout), (line) => line.trim()))
  if (initDefaultRef && present.has(initDefaultRef)) {
    return initDefaultRef
  }
  return candidateHeadRef && present.has(candidateHeadRef) ? candidateHeadRef : null
}

/** Like readDefaultBaseRefViaExec, but a failed read counts as no default base. */
export async function resolveDefaultBaseRefViaExec(exec: GitExec): Promise<string | null> {
  try {
    return await readDefaultBaseRefViaExec(exec)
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

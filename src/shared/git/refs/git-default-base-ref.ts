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
  return (await readRecordedDefaultBaseRefViaExec(exec)) ?? readUnrecordedDefaultBranchViaExec(exec)
}

/** The branch origin/HEAD records, else the first probe that exists. */
export async function readRecordedDefaultBaseRefViaExec(exec: GitExec): Promise<string | null> {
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
  return DEFAULT_BASE_REF_PROBES.find(({ ref }) => presentRefs.has(ref))?.returnAs ?? null
}

async function listRefs(exec: GitExec, args: string[]): Promise<string[]> {
  const { stdout } = await exec(['for-each-ref', '--format=%(refname)', ...args])
  return Array.from(iterateProcessOutputLines(stdout), (line) => line.trim())
}

/**
 * For a repo without origin/HEAD, main or master, such as one that was published with a push, which records
 * no origin/HEAD: init.defaultBranch, else the primary checkout's branch. As with the probes, the one on origin
 * comes before the local one, which is qualified because clients read a bare name other than main/master as a
 * remote ref.
 */
export async function readUnrecordedDefaultBranchViaExec(exec: GitExec): Promise<string | null> {
  const isEmpty = async (folder: string): Promise<boolean> =>
    (await listRefs(exec, ['--count=1', folder])).length === 0
  // A repo that only knows another remote may have its default branch there.
  if (!(await isEmpty('refs/remotes/')) && (await isEmpty('refs/remotes/origin/'))) {
    return null
  }
  const initDefaultBranch = (await readGitConfigSnapshot(exec)).get('init.defaultbranch')?.at(-1)
  const primaryHead = await exec(['symbolic-ref', '--quiet', 'main-worktree/HEAD'])
    .then(({ stdout }) => stdout.trim())
    .catch(() => '')
  const candidates = [initDefaultBranch ?? '', primaryHead.replace(/^refs\/heads\//, '')]
    .filter(Boolean)
    .flatMap((name) => [`refs/remotes/origin/${name}`, `refs/heads/${name}`])
  if (candidates.length === 0) {
    return null
  }
  const present = await listRefs(
    exec,
    // The character class forces exact matching, as above.
    candidates.map((ref) => ref.replace(/[*?[\]\\]/g, '\\$&').replace(/^(refs\/\w+)s\//, '$1[s]/'))
  )
  const found = candidates.find((ref) => present.includes(ref))
  return found?.replace(/^refs\/remotes\//, '') ?? null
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

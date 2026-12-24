import { iterateProcessOutputLines } from '../../process-observation/process-output-field-scanner'
import { readGitConfigSnapshot } from '../commands/git-config-snapshot-runner'

export const DEFAULT_BASE_REF_PROBES: readonly { ref: string; returnAs: string }[] = [
  { ref: 'refs/remotes/origin/main', returnAs: 'origin/main' },
  { ref: 'refs/remotes/origin/master', returnAs: 'origin/master' },
  { ref: 'refs/heads/main', returnAs: 'main' },
  { ref: 'refs/heads/master', returnAs: 'master' }
]

export type GitExec = (argv: string[]) => Promise<{ stdout: string }>

export type ReadDefaultBaseRefOptions = {
  /** Remote to probe after `origin` and before local `main`/`master` (e.g. a non-`origin` primary remote). */
  preferredRemote?: string | null
}

const ORIGIN_BASE_REF_PROBES = DEFAULT_BASE_REF_PROBES.filter(({ ref }) =>
  ref.startsWith('refs/remotes/origin/')
)
const LOCAL_BASE_REF_PROBES = DEFAULT_BASE_REF_PROBES.filter(({ ref }) =>
  ref.startsWith('refs/heads/')
)

function normalizePreferredRemote(preferredRemote: string | null | undefined): string | null {
  const trimmed = preferredRemote?.trim()
  if (!trimmed || trimmed === 'origin' || trimmed.startsWith('-') || trimmed.includes('@{')) {
    return null
  }
  const segments = trimmed.split('/')
  if (
    segments.some(
      (segment) =>
        segment.length === 0 || segment === '.' || segment === '..' || /[\s\\*?[~^:]/.test(segment)
    )
  ) {
    return null
  }
  return trimmed
}

/** Resolve the same default-base ordering through a host-owned Git executor; a failed read rejects. */
export async function readDefaultBaseRefViaExec(
  exec: GitExec,
  options?: ReadDefaultBaseRefOptions
): Promise<string | null> {
  const originHeadRef = 'refs/remotes/origin/HEAD'
  const preferredRemote = normalizePreferredRemote(options?.preferredRemote)
  const preferredHeadRef = preferredRemote ? `refs/remotes/${preferredRemote}/HEAD` : null
  const preferredProbes = preferredRemote
    ? [
        { ref: `refs/remotes/${preferredRemote}/main`, returnAs: `${preferredRemote}/main` },
        { ref: `refs/remotes/${preferredRemote}/master`, returnAs: `${preferredRemote}/master` }
      ]
    : []
  const refs = [
    originHeadRef,
    ...ORIGIN_BASE_REF_PROBES.map(({ ref }) => ref),
    ...(preferredHeadRef ? [preferredHeadRef] : []),
    ...preferredProbes.map(({ ref }) => ref),
    ...LOCAL_BASE_REF_PROBES.map(({ ref }) => ref)
  ]
  // A character class forces exact matching instead of including descendants such as main/topic.
  const patterns = refs.map((ref) => `${ref.slice(0, -1)}[${ref.slice(-1)}]`)
  const { stdout } = await exec(['for-each-ref', '--format=%(refname)%00%(symref)', ...patterns])
  const presentRefs = new Set<string>()
  let originHeadTarget: string | null = null
  let preferredHeadTarget: string | null = null
  for (const line of iterateProcessOutputLines(stdout)) {
    const separator = line.indexOf('\0')
    if (separator === -1) {
      continue
    }
    const ref = line.slice(0, separator)
    const target = line.slice(separator + 1)
    if (ref === originHeadRef && target) {
      originHeadTarget = target.replace(/^refs\/remotes\//, '')
    } else if (preferredHeadRef && ref === preferredHeadRef && target) {
      preferredHeadTarget = target.replace(/^refs\/remotes\//, '')
    }
    presentRefs.add(ref)
  }
  if (originHeadTarget) {
    return originHeadTarget
  }
  const originProbe = ORIGIN_BASE_REF_PROBES.find(({ ref }) => presentRefs.has(ref))
  if (originProbe) {
    return originProbe.returnAs
  }
  if (preferredHeadTarget) {
    return preferredHeadTarget
  }
  const preferredProbe = preferredProbes.find(({ ref }) => presentRefs.has(ref))
  if (preferredProbe) {
    return preferredProbe.returnAs
  }
  if (!preferredRemote) {
    const uniqueRemoteHead = await readUniqueRemoteHeadViaExec(exec)
    if (uniqueRemoteHead) {
      return uniqueRemoteHead
    }
  }
  return (
    LOCAL_BASE_REF_PROBES.find(({ ref }) => presentRefs.has(ref))?.returnAs ??
    readRemotelessDefaultBranchViaExec(exec)
  )
}

async function readUniqueRemoteHeadViaExec(exec: GitExec): Promise<string | null> {
  // Enumerate `refs/remotes/` rather than `refs/remotes/*/HEAD` so slash-containing remote names (e.g. `team/gitea`) match.
  const { stdout } = await exec([
    'for-each-ref',
    '--format=%(refname)%00%(symref)',
    'refs/remotes/'
  ])
  const targets: string[] = []
  for (const line of iterateProcessOutputLines(stdout)) {
    const separator = line.indexOf('\0')
    if (separator === -1) {
      continue
    }
    const ref = line.slice(0, separator)
    const target = line.slice(separator + 1).trim()
    if (ref.endsWith('/HEAD') && target.startsWith('refs/remotes/')) {
      targets.push(target.slice('refs/remotes/'.length))
    }
  }
  return targets.length === 1 ? targets[0] : null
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
export async function resolveDefaultBaseRefViaExec(
  exec: GitExec,
  options?: ReadDefaultBaseRefOptions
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

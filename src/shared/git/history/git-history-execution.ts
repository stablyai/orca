import { loadGitHistoryRefs, validateHistoryRefs } from './git-history-revisions'
import { gitHistoryTokens } from './git-history-token-store'
import {
  GIT_HISTORY_COMMIT_FORMAT,
  gitHistoryRefFromFullName,
  parseGitHistoryLog,
  shortGitHash
} from './git-history-log-parser'
import {
  GIT_HISTORY_DEFAULT_LIMIT,
  GIT_HISTORY_MAX_LIMIT,
  type GitHistoryExecutor,
  type GitHistoryItemRef,
  type GitHistoryOptions,
  type GitHistoryResult
} from './git-history-types'
import { getGitCurrentBranchName } from '../refs/git-current-branch'
import { isBaseOfItself, resolveBranchRange } from './git-history-branch-range'

function clampHistoryLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit)) {
    return GIT_HISTORY_DEFAULT_LIMIT
  }
  return Math.min(
    GIT_HISTORY_MAX_LIMIT,
    Math.max(1, Math.trunc(limit ?? GIT_HISTORY_DEFAULT_LIMIT))
  )
}

async function resolveCommit(
  git: GitHistoryExecutor,
  cwd: string,
  ref: string
): Promise<string | null> {
  if (!ref || ref.startsWith('-')) {
    return null
  }
  try {
    const { stdout } = await git(
      ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`],
      cwd
    )
    const oid = stdout.trim()
    return oid || null
  } catch {
    return null
  }
}

async function resolveSymbolicFullName(
  git: GitHistoryExecutor,
  cwd: string,
  ref: string
): Promise<string | null> {
  if (!ref || ref.startsWith('-')) {
    return null
  }
  try {
    const { stdout } = await git(
      ['rev-parse', '--symbolic-full-name', '--end-of-options', ref],
      cwd
    )
    // --symbolic-full-name echoes --end-of-options; skip it or branches/tags fall through ref-prefix checks as commits.
    return (
      stdout
        .trim()
        .split(/\r?\n/)
        .find((line) => line && line !== '--end-of-options') ?? null
    )
  } catch {
    return null
  }
}

async function resolveCurrentRef(
  git: GitHistoryExecutor,
  cwd: string,
  headOid: string
): Promise<{ currentRef: GitHistoryItemRef; branchName: string | null }> {
  const branchName = await getGitCurrentBranchName((args) => git(args, cwd))
  if (branchName) {
    return {
      branchName,
      currentRef: {
        id: `refs/heads/${branchName}`,
        name: branchName,
        revision: headOid,
        category: 'branches'
      }
    }
  }

  return {
    branchName: null,
    currentRef: {
      id: headOid,
      name: shortGitHash(headOid),
      revision: headOid,
      category: 'commits'
    }
  }
}

async function resolveUpstreamRef(
  git: GitHistoryExecutor,
  cwd: string,
  branchName: string | null
): Promise<GitHistoryItemRef | undefined> {
  if (!branchName) {
    return undefined
  }
  try {
    const { stdout } = await git(
      ['for-each-ref', '--format=%(upstream)%00%(upstream:short)', `refs/heads/${branchName}`],
      cwd
    )
    const [fullName, shortName] = stdout.split('\0')
    const upstreamRef = fullName?.trim()
    const upstreamShortName = shortName?.trim()
    if (!upstreamRef || !upstreamShortName) {
      return undefined
    }
    // Resolve upstream names then commit OIDs; %(upstream:objectname) is not portable across Git versions.
    const oid = await resolveCommit(git, cwd, upstreamRef)
    return oid ? gitHistoryRefFromFullName(upstreamRef, upstreamShortName, oid) : undefined
  } catch {
    return undefined
  }
}

async function resolveNamedRef(
  git: GitHistoryExecutor,
  cwd: string,
  ref: string | null | undefined
): Promise<GitHistoryItemRef | undefined> {
  const normalized = ref?.trim()
  if (!normalized || normalized.startsWith('-')) {
    return undefined
  }
  const [revision, fullName] = await Promise.all([
    resolveCommit(git, cwd, normalized),
    resolveSymbolicFullName(git, cwd, normalized)
  ])
  return revision ? gitHistoryRefFromFullName(fullName, normalized, revision) : undefined
}

/** Host's compare base for a branch page, so the page cuts where branch compare does; null keeps the ref's own tip. */
type GitHistoryBranchBaseResolver = (baseRefId: string) => Promise<string | null>

export async function loadGitHistoryFromExecutor(
  git: GitHistoryExecutor,
  cwd: string,
  options: GitHistoryOptions = {},
  resolveBranchBaseOid?: GitHistoryBranchBaseResolver
): Promise<GitHistoryResult> {
  const limit = clampHistoryLimit(options.limit)
  const refs = options.branchOnly ? 'head' : (options.refs ?? 'head')
  validateHistoryRefs(refs)
  const empty = {
    items: [],
    hasIncomingChanges: false,
    hasOutgoingChanges: false,
    hasMore: false,
    limit,
    refs,
    ...(Array.isArray(refs) ? { resolvedRefs: [] } : {})
  }
  const requestedToken = options.branchOnly ? undefined : options.historyToken
  const pinned =
    requestedToken !== undefined ? gitHistoryTokens.get(requestedToken, cwd, refs) : undefined
  if (requestedToken !== undefined && !pinned) {
    return { ...empty, historyChanged: true }
  }
  const headOid = await resolveCommit(git, cwd, 'HEAD')
  const current = headOid ? await resolveCurrentRef(git, cwd, headOid) : undefined
  const currentRef = current?.currentRef
  const branchName = current?.branchName ?? null
  const [remoteRef, namedBaseRef] = await Promise.all([
    // The branch list shows no upstream state, so skip its Git commands.
    options.branchOnly && options.branchListOnly
      ? undefined
      : resolveUpstreamRef(git, cwd, branchName),
    resolveNamedRef(git, cwd, options.baseRef)
  ])

  const branchBaseOid =
    options.branchOnly && namedBaseRef && namedBaseRef.id !== currentRef?.id
      ? await resolveBranchBaseOid?.(namedBaseRef.id)
      : null
  const rawBaseRef =
    namedBaseRef && branchBaseOid ? { ...namedBaseRef, revision: branchBaseOid } : namedBaseRef

  const baseRef =
    rawBaseRef && rawBaseRef.id !== remoteRef?.id && rawBaseRef.id !== currentRef?.id
      ? rawBaseRef
      : undefined

  // The base may equal the upstream here (a branch tracking main), unlike the graph's comparison base.
  const branchBase =
    headOid &&
    currentRef &&
    options.branchOnly &&
    rawBaseRef?.revision &&
    !(await isBaseOfItself(git, cwd, rawBaseRef, currentRef))
      ? options.branchListOnly
        ? // The list needs only the base to cut at; its counts cost several Git commands per read.
          { range: { baseRef: rawBaseRef }, unpushedIds: null }
        : await resolveBranchRange(git, cwd, headOid, rawBaseRef)
      : undefined

  // Keep upstream/base as comparison metadata so old workspaces do not gain fetched commits outside their HEAD history.
  let historyRevisions = branchBase
    ? [headOid!, `^${branchBase.range.baseRef.revision}`]
    : headOid
      ? [headOid]
      : []
  let resolvedRefs: string[] | undefined
  if (pinned) {
    historyRevisions = pinned.revisions
    resolvedRefs = pinned.resolvedRefs
  } else if (refs !== 'head') {
    const catalog = await loadGitHistoryRefs(git, cwd)
    const selected = Array.isArray(refs) ? new Set(refs) : undefined
    const chosen = selected ? catalog.filter((ref) => selected.has(ref.id)) : catalog
    resolvedRefs = selected ? chosen.map((ref) => ref.id).sort() : undefined
    historyRevisions = [
      ...new Set([
        ...(refs === 'all' && headOid ? [headOid] : []),
        ...chosen.flatMap((ref) => (ref.revision ? [ref.revision] : []))
      ])
    ]
  }
  const historyToken =
    requestedToken ??
    (options.refs !== undefined && !options.branchOnly
      ? gitHistoryTokens.put(cwd, refs, historyRevisions, resolvedRefs)
      : undefined)
  const echo = { refs, ...(resolvedRefs ? { resolvedRefs } : {}), historyToken }
  if (!historyRevisions.length) {
    return { ...empty, ...echo }
  }
  const skip = clampHistorySkip(options.skip)

  let mergeBase: string | undefined
  // Git Graph (the only sender of refs) colours lanes by remoteRef and never reads the merge base.
  if (
    options.refs === undefined &&
    remoteRef?.revision &&
    currentRef?.revision &&
    remoteRef.revision !== currentRef.revision
  ) {
    try {
      const { stdout } = await git(['merge-base', currentRef?.revision, remoteRef.revision], cwd)
      mergeBase = stdout.trim() || undefined
    } catch {
      mergeBase = undefined
    }
  }

  // A shortstat costs one diff per commit, so only a branch range page or an explicit request pays it.
  const withStatistics =
    !options.branchListOnly && (branchBase !== undefined || options.includeStatistics === true)

  let stdout: string
  try {
    const result = await git(
      [
        'log',
        '--no-show-signature',
        '--no-color',
        '--encoding=UTF-8',
        `--format=${GIT_HISTORY_COMMIT_FORMAT}`,
        '-z',
        '--topo-order',
        '--decorate=full',
        ...(withStatistics ? ['--shortstat'] : []),
        ...(skip > 0 ? [`--skip=${skip}`] : []),
        `-n${limit + 1}`,
        ...(refs === 'head' && !pinned ? historyRevisions : ['--stdin'])
      ],
      cwd,
      refs === 'head' && !pinned ? undefined : `${historyRevisions.join('\n')}\n`
    )
    stdout = result.stdout
  } catch (error) {
    if (pinned && /bad object|unknown revision|invalid object|bad revision/i.test(String(error))) {
      return { ...empty, ...echo, historyChanged: true }
    }
    throw error
  }
  const parsed = parseGitHistoryLog(stdout)
  const items = parsed.slice(0, limit)
  if (branchBase && !options.branchListOnly) {
    for (const item of items) {
      item.pushed = branchBase.unpushedIds ? !branchBase.unpushedIds.has(item.id) : false
    }
  }
  const hasIncomingChanges =
    Boolean(remoteRef?.revision && mergeBase) && remoteRef?.revision !== mergeBase
  const hasOutgoingChanges =
    Boolean(currentRef?.revision && remoteRef?.revision && mergeBase) &&
    currentRef?.revision !== mergeBase

  return {
    items,
    ...echo,
    currentRef,
    remoteRef,
    baseRef,
    mergeBase,
    hasIncomingChanges,
    hasOutgoingChanges,
    hasMore: parsed.length > limit,
    limit,
    ...(branchBase ? { branch: branchBase.range } : {}),
    ...(options.skip !== undefined ? { skip } : {})
  }
}

function clampHistorySkip(skip: number | undefined): number {
  return Number.isFinite(skip) ? Math.max(0, Math.trunc(skip ?? 0)) : 0
}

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
  type GitHistoryItem,
  type GitHistoryItemRef,
  type GitHistoryOptions,
  type GitHistoryResult
} from './git-history-types'
import { getGitCurrentBranchName } from '../refs/git-current-branch'
import { GIT_COMMITTED_DIFF_OPTIONS } from '../diff/git-change-list'
import { isBaseOfItself, resolveBranchRange } from './git-history-branch-range'
import { resolveBranchPageBaseRef, resolveCommit, resolveNamedRef } from './git-history-named-refs'

// Without a commit-graph file, --topo-order walks all history for any -n, so one read serves the next pages.
const GIT_HISTORY_READ_AHEAD = 500

function clampHistoryLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit)) {
    return GIT_HISTORY_DEFAULT_LIMIT
  }
  return Math.min(
    GIT_HISTORY_MAX_LIMIT,
    Math.max(1, Math.trunc(limit ?? GIT_HISTORY_DEFAULT_LIMIT))
  )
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

// Large merges can take many seconds to diff, and the page waits for these optional counts.
const MERGE_STATISTICS_TIMEOUT_MS = 500

async function addMergeStatistics(
  git: GitHistoryExecutor,
  cwd: string,
  items: GitHistoryItem[]
): Promise<void> {
  const merges = items.filter((item) => item.parentIds.length > 1 && !item.statistics)
  if (!merges.length) {
    return
  }

  let stdout: string
  try {
    const result = await git(
      [
        'diff-tree',
        '--stdin',
        '--format=%H',
        '-r',
        '-z',
        '--shortstat',
        ...GIT_COMMITTED_DIFF_OPTIONS
      ],
      cwd,
      `${merges.map((item) => `${item.id} ${item.parentIds[0]}`).join('\n')}\n`,
      { signal: AbortSignal.timeout(MERGE_STATISTICS_TIMEOUT_MS) }
    )
    stdout = result.stdout
  } catch {
    // Offline and time-limited: without the blobs or the time, the page shows no merge counts.
    return
  }

  const statisticsById = new Map(
    parseGitHistoryLog(stdout).map((item) => [item.id, item.statistics])
  )
  for (const merge of merges) {
    const statistics = statisticsById.get(merge.id)
    if (statistics) {
      merge.statistics = statistics
    }
  }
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
  const { currentRefBefore, currentRefSignal } = options
  if (currentRefSignal || currentRefBefore !== undefined) {
    // A time already past throws here, so Git never starts late.
    const signal = currentRefSignal ?? AbortSignal.timeout(currentRefBefore! - Date.now())
    const args = ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD']
    const { stdout } = await git(args, cwd, undefined, { signal })
    const [oid, ref] = stdout.trim().split(/\r?\n/)
    return { ...empty, currentRef: gitHistoryRefFromFullName(ref, ref, oid) }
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
    options.branchOnly
      ? resolveBranchPageBaseRef(git, cwd, options.baseRef)
      : resolveNamedRef(git, cwd, options.baseRef)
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
        : await resolveBranchRange(git, cwd, headOid, rawBaseRef, remoteRef?.id)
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

  let parsed = pinned && gitHistoryTokens.takeAhead(historyToken!, skip, limit)
  if (!parsed) {
    const readLog = (count: number) =>
      git(
        [
          'log',
          '--no-show-signature',
          '--no-color',
          '--encoding=UTF-8',
          `--format=${GIT_HISTORY_COMMIT_FORMAT}`,
          '-z',
          '--topo-order',
          '--decorate=full',
          ...(branchBase && !options.branchListOnly
            ? ['--shortstat', ...GIT_COMMITTED_DIFF_OPTIONS]
            : []),
          ...(skip > 0 ? [`--skip=${skip}`] : []),
          `-n${count + 1}`,
          ...(refs === 'head' && !pinned ? historyRevisions : ['--stdin'])
        ],
        cwd,
        refs === 'head' && !pinned ? undefined : `${historyRevisions.join('\n')}\n`
      )
    try {
      const { stdout } = pinned
        ? await readLog(GIT_HISTORY_READ_AHEAD).catch((error: unknown) => {
            // Very long commit messages can fit one page but not the read-ahead.
            if (/\bmaxBuffer\b/i.test(String(error))) {
              return readLog(limit)
            }
            throw error
          })
        : await readLog(limit)
      parsed = parseGitHistoryLog(stdout)
    } catch (error) {
      if (
        pinned &&
        /bad object|unknown revision|invalid object|bad revision/i.test(String(error))
      ) {
        return { ...empty, ...echo, historyChanged: true }
      }
      throw error
    }
    if (pinned) {
      gitHistoryTokens.keepAhead(historyToken!, skip, parsed)
    }
  }
  const items = parsed.slice(0, limit)
  if (branchBase && !options.branchListOnly) {
    await addMergeStatistics(git, cwd, items)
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

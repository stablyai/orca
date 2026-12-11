import { loadGitHistoryRefs, validateHistoryRefs } from './git-history-revisions'
import { gitHistoryTokens } from './git-history-token-store'
import { GIT_HISTORY_COMMIT_FORMAT, parseGitHistoryLog } from './git-history-log-parser'
import {
  GIT_HISTORY_DEFAULT_LIMIT,
  GIT_HISTORY_MAX_LIMIT,
  type GitHistoryExecutor,
  type GitHistoryItemRef,
  type GitHistoryOptions,
  type GitHistoryResult
} from './git-history-types'
import { isBaseOfItself, resolveBranchRange } from './git-history-branch-range'
import {
  resolveCommit,
  resolveCurrentRef,
  resolveNamedRef,
  resolveUpstreamRef
} from './git-history-ref-resolution'

function clampHistoryLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit)) {
    return GIT_HISTORY_DEFAULT_LIMIT
  }
  return Math.min(
    GIT_HISTORY_MAX_LIMIT,
    Math.max(1, Math.trunc(limit ?? GIT_HISTORY_DEFAULT_LIMIT))
  )
}

export async function loadGitHistoryFromExecutor(
  git: GitHistoryExecutor,
  cwd: string,
  options: GitHistoryOptions = {}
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
    requestedToken !== undefined
      ? gitHistoryTokens.get(requestedToken, cwd, refs, options.baseRef)
      : undefined
  if (requestedToken !== undefined && !pinned) {
    return { ...empty, historyChanged: true }
  }

  let currentRef: GitHistoryItemRef | undefined
  let remoteRef: GitHistoryItemRef | undefined
  let baseRef: GitHistoryItemRef | undefined
  let mergeBase: string | undefined
  let branchBase:
    | {
        range: { baseRef: GitHistoryItemRef; ahead?: number; behind?: number }
        unpushedIds: ReadonlySet<string> | null
      }
    | undefined
  let historyRevisions: string[]
  let resolvedRefs: string[] | undefined

  if (pinned) {
    // Reuse pinned ref metadata so "Load more" pagination runs only `git log` instead of 7 extra git spawns.
    currentRef = pinned.meta?.currentRef
    remoteRef = pinned.meta?.remoteRef
    baseRef = pinned.meta?.baseRef
    mergeBase = pinned.meta?.mergeBase
    historyRevisions = pinned.revisions
    resolvedRefs = pinned.resolvedRefs
  } else {
    const headOid = await resolveCommit(git, cwd, 'HEAD')
    const current = headOid ? await resolveCurrentRef(git, cwd, headOid) : undefined
    currentRef = current?.currentRef
    const branchName = current?.branchName ?? null
    const [resolvedRemoteRef, rawBaseRef] = await Promise.all([
      resolveUpstreamRef(git, cwd, branchName),
      resolveNamedRef(git, cwd, options.baseRef)
    ])
    remoteRef = resolvedRemoteRef

    baseRef =
      rawBaseRef && rawBaseRef.id !== remoteRef?.id && rawBaseRef.id !== currentRef?.id
        ? rawBaseRef
        : undefined

    // The base may equal the upstream here (a branch tracking main), unlike the graph's comparison base.
    branchBase =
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
    historyRevisions = branchBase
      ? [headOid!, `^${branchBase.range.baseRef.revision}`]
      : headOid
        ? [headOid]
        : []
    if (refs !== 'head') {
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
    if (
      historyRevisions.length > 0 &&
      remoteRef?.revision &&
      currentRef?.revision &&
      remoteRef.revision !== currentRef.revision
    ) {
      try {
        const { stdout } = await git(['merge-base', currentRef.revision, remoteRef.revision], cwd)
        mergeBase = stdout.trim() || undefined
      } catch {
        mergeBase = undefined
      }
    }
  }

  const historyToken =
    requestedToken ??
    (options.refs !== undefined && !options.branchOnly
      ? gitHistoryTokens.put(cwd, refs, historyRevisions, resolvedRefs, options.baseRef, {
          currentRef,
          remoteRef,
          baseRef,
          mergeBase
        })
      : undefined)
  const echo = { refs, ...(resolvedRefs ? { resolvedRefs } : {}), historyToken }
  if (!historyRevisions.length) {
    return { ...empty, ...echo }
  }
  const skip = clampHistorySkip(options.skip)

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
        ...(branchBase && !options.branchListOnly ? ['--shortstat'] : []),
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

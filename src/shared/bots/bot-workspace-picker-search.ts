import {
  includesComposedSearchText,
  toComposedSearchQuery,
  type ComposedSearchQuery
} from '../quick-open/quick-open-path-search'

export type WorkspacePickerRepoItem = {
  id: string
  displayName: string
  path: string
  kind: 'git' | 'folder'
  hostId: string
  hostLabel?: string
  server?: string
  isBoundProject?: boolean
  /** Smaller index = more recently used. */
  recentOrder?: number
}

export type WorkspacePickerWorktreeItem = {
  id: string
  repoId: string
  repoName: string
  displayName: string
  branch: string
  path: string
  isMainWorktree?: boolean
  hostId: string
  hostLabel?: string
  server?: string
  isFolderWorkspace?: boolean
  isBoundProject?: boolean
  /** Smaller index = more recently used. */
  recentOrder?: number
}

function isFuzzySubsequence(text: string, query: string): boolean {
  let qi = 0
  for (let ti = 0; ti < text.length && qi < query.length; ti += 1) {
    if (text[ti] === query[qi]) {
      qi += 1
    }
  }
  return qi === query.length
}

function scoreField(text: string, composed: ComposedSearchQuery): number | null {
  const lower = text.toLowerCase()
  if (!composed.lower) {
    return 0
  }
  if (
    lower.startsWith(composed.lower) ||
    (composed.composed && lower.normalize('NFC').startsWith(composed.composed))
  ) {
    return 0
  }
  if (includesComposedSearchText(lower, composed)) {
    return 1
  }
  const words = composed.lower.split(/\s+/).filter(Boolean)
  if (
    words.length > 1 &&
    words.every((word) => includesComposedSearchText(lower, toComposedSearchQuery(word)))
  ) {
    return 2
  }
  if (isFuzzySubsequence(lower, composed.lower)) {
    return 3
  }
  return null
}

function bestScore(fields: readonly string[], query: string): number | null {
  const trimmed = query.trim()
  if (!trimmed) {
    return 0
  }
  const composed = toComposedSearchQuery(trimmed)
  let best: number | null = null
  for (let i = 0; i < fields.length; i += 1) {
    const s = scoreField(fields[i], composed)
    if (s !== null) {
      const weighted = s * 10 + i
      if (best === null || weighted < best) {
        best = weighted
      }
    }
  }
  if (best !== null) {
    return best
  }
  // Multi-word query across combined fields (e.g. "my-app feat/auth")
  const words = trimmed.split(/\s+/).filter(Boolean)
  if (words.length > 1) {
    const joined = fields.join(' ').toLowerCase()
    if (words.every((word) => includesComposedSearchText(joined, toComposedSearchQuery(word)))) {
      return 25
    }
  }
  return null
}

function compareRecency(a: number | undefined, b: number | undefined): number {
  if (a !== undefined && b !== undefined) {
    return a - b
  }
  if (a !== undefined) {
    return -1
  }
  if (b !== undefined) {
    return 1
  }
  return 0
}

export function rankWorkspacePickerRepos(
  repos: readonly WorkspacePickerRepoItem[],
  query: string
): WorkspacePickerRepoItem[] {
  const ranked: { item: WorkspacePickerRepoItem; score: number }[] = []
  for (const item of repos) {
    const score = bestScore([item.displayName, item.path, item.hostLabel ?? ''], query)
    if (score !== null) {
      ranked.push({ item, score })
    }
  }
  ranked.sort((a, b) => {
    if (query.trim() && a.score !== b.score) {
      return a.score - b.score
    }
    const boundDiff =
      Number(Boolean(b.item.isBoundProject)) - Number(Boolean(a.item.isBoundProject))
    if (boundDiff !== 0) {
      return boundDiff
    }
    const recentDiff = compareRecency(a.item.recentOrder, b.item.recentOrder)
    if (recentDiff !== 0) {
      return recentDiff
    }
    const remoteDiff = Number(Boolean(a.item.server)) - Number(Boolean(b.item.server))
    if (remoteDiff !== 0) {
      return remoteDiff
    }
    return a.item.displayName.localeCompare(b.item.displayName)
  })
  return ranked.map((entry) => entry.item)
}

export function rankWorkspacePickerWorktrees(
  worktrees: readonly WorkspacePickerWorktreeItem[],
  query: string,
  options: { scopedRepoId?: string | null; scopedServer?: string; showAllRepos?: boolean } = {}
): WorkspacePickerWorktreeItem[] {
  const scoped = options.scopedRepoId && !options.showAllRepos ? options.scopedRepoId : null
  const filtered = scoped
    ? worktrees.filter(
        (wt) =>
          wt.repoId === scoped &&
          (options.scopedServer === undefined || wt.server === options.scopedServer)
      )
    : worktrees

  const ranked: { item: WorkspacePickerWorktreeItem; score: number }[] = []
  for (const item of filtered) {
    const score = bestScore(
      [item.branch, item.displayName, item.repoName, item.path, item.hostLabel ?? ''],
      query
    )
    if (score !== null) {
      ranked.push({ item, score })
    }
  }
  ranked.sort((a, b) => {
    if (query.trim() && a.score !== b.score) {
      return a.score - b.score
    }
    const boundDiff =
      Number(Boolean(b.item.isBoundProject)) - Number(Boolean(a.item.isBoundProject))
    if (boundDiff !== 0) {
      return boundDiff
    }
    const recentDiff = compareRecency(a.item.recentOrder, b.item.recentOrder)
    if (recentDiff !== 0) {
      return recentDiff
    }
    const remoteDiff = Number(Boolean(a.item.server)) - Number(Boolean(b.item.server))
    if (remoteDiff !== 0) {
      return remoteDiff
    }
    const mainDiff = Number(Boolean(b.item.isMainWorktree)) - Number(Boolean(a.item.isMainWorktree))
    if (mainDiff !== 0) {
      return mainDiff
    }
    return (a.item.branch || a.item.displayName).localeCompare(b.item.branch || b.item.displayName)
  })
  return ranked.map((entry) => entry.item)
}

/** Shortens long POSIX or Windows paths to the trailing 2-3 segments for compact picker rows. */
export function formatShortDisplayPath(fullPath: string): string {
  const trimmed = fullPath.trim()
  if (!trimmed) {
    return ''
  }
  const sep = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/'
  const parts = trimmed.split(/[/\\]+/).filter(Boolean)
  if (parts.length <= 3) {
    return trimmed
  }
  return `…${sep}${parts.slice(-3).join(sep)}`
}

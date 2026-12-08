import type { ManualRepoOrderEntry } from '../ui-chrome/ui-chrome-types'
import type { Repo } from '../repository/repo-types'
import { applyManualRepoOrder } from '../repository/manual-repo-order'
import {
  getProjectIdentityKey,
  isHostLocalProjectId,
  isProjectRemoteIdentityPending
} from '../project/host-setup/project-host-setup-projection'

export const PROJECT_ORDER_FILE_VERSION = 1
export const MAX_CANONICAL_PROJECT_ORDER_ENTRIES = 10_000
export const MAX_CANONICAL_PROJECT_ORDER_KEY_LENGTH = 512

export type ProjectOrderFileStatus = 'missing' | 'ok' | 'invalid'

export type ProjectOrderFileState = {
  status: ProjectOrderFileStatus
  exists: boolean
  projects: readonly string[]
  revision: number
  error?: string
}

export type RecordProjectOrderFileResult = ProjectOrderFileState & {
  written: boolean
  writeError?: string
}

export type CanonicalProjectOrderRepo = Pick<
  Repo,
  'id' | 'kind' | 'displayName' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'
>

const FOLDER_KEY_PREFIX = 'folder:'
const LOCAL_KEY_PREFIX = 'local:'
const GITHUB_KEY_PREFIX = 'github:'
const GIT_KEY_PREFIX = 'git:'

const ASCII_PERCENT_ESCAPE = /(%[0-7][0-9A-Fa-f])/g

function normalizeUrlPathUnicode(path: string): string {
  if (!path.includes('%')) {
    return path.normalize('NFC')
  }
  // Keep reserved ASCII percent-escapes (%2F, %20, %25, ...) verbatim while unifying UTF-8 NFC/NFD runs.
  // Re-encode Unicode whitespace (e.g. %C2%A0) so a subsequent trim() cannot strip trailing characters and collide keys.
  return path
    .split(ASCII_PERCENT_ESCAPE)
    .map((part, index) => {
      if (index % 2 === 1) {
        return part
      }
      try {
        return decodeURIComponent(part)
          .normalize('NFC')
          .replace(/\s/gu, (ch) => encodeURIComponent(ch))
      } catch {
        return part.normalize('NFC')
      }
    })
    .join('')
}

export function normalizeCanonicalProjectOrderKey(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim().normalize('NFC')
  if (!trimmed || trimmed.length > MAX_CANONICAL_PROJECT_ORDER_KEY_LENGTH) {
    return null
  }
  const lower = trimmed.toLowerCase()
  if (lower.startsWith(GIT_KEY_PREFIX)) {
    // Preserve path case on generic Git servers while normalizing scheme, host, and UTF-8 URL encoding.
    const body = trimmed.slice(GIT_KEY_PREFIX.length)
    const slashIdx = body.indexOf('/')
    if (slashIdx <= 0) {
      return `${GIT_KEY_PREFIX}${body.toLowerCase()}`
    }
    const host = body.slice(0, slashIdx).toLowerCase()
    const path = normalizeUrlPathUnicode(body.slice(slashIdx + 1))
    return `${GIT_KEY_PREFIX}${host}/${path}`
  }
  if (lower.startsWith(GITHUB_KEY_PREFIX)) {
    return `${GITHUB_KEY_PREFIX}${normalizeUrlPathUnicode(trimmed.slice(GITHUB_KEY_PREFIX.length)).toLowerCase()}`
  }
  if (lower.startsWith(FOLDER_KEY_PREFIX) || lower.startsWith(LOCAL_KEY_PREFIX)) {
    return lower
  }
  return lower
}

export function normalizeCanonicalProjectOrder(
  value: unknown,
  maxEntries: number = MAX_CANONICAL_PROJECT_ORDER_ENTRIES
): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (result.length >= maxEntries) {
      break
    }
    const key = normalizeCanonicalProjectOrderKey(item)
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push(key)
  }
  return result
}

export function getCanonicalProjectOrderKey(repo: CanonicalProjectOrderRepo): string {
  const identityKey = getProjectIdentityKey(repo)
  if (!isHostLocalProjectId(identityKey)) {
    return normalizeCanonicalProjectOrderKey(identityKey) ?? identityKey.normalize('NFC')
  }
  const normalizedName = repo.displayName.trim().normalize('NFC').toLowerCase()
  if (normalizedName) {
    const prefix = repo.kind === 'folder' ? FOLDER_KEY_PREFIX : LOCAL_KEY_PREFIX
    return `${prefix}${normalizedName}`
  }
  return identityKey.normalize('NFC').toLowerCase()
}

export function extractCanonicalProjectOrderKeys(
  repos: readonly CanonicalProjectOrderRepo[]
): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const repo of repos) {
    // Skip Git repos whose remote identity has not been probed yet so we don't persist a temporary local:<name> key.
    if (repo.kind !== 'folder' && isProjectRemoteIdentityPending(repo)) {
      continue
    }
    const key = normalizeCanonicalProjectOrderKey(getCanonicalProjectOrderKey(repo))
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    keys.push(key)
  }
  return keys
}

function sameArrayElements<T>(left: readonly T[], right: readonly T[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return false
    }
  }
  return true
}

export function applyCanonicalProjectOrder<T extends CanonicalProjectOrderRepo>(
  repos: readonly T[],
  canonicalOrder: readonly string[] | null | undefined
): readonly T[] {
  const normalized = normalizeCanonicalProjectOrder(canonicalOrder)
  if (normalized.length === 0 || repos.length <= 1) {
    return repos
  }
  const rankByKey = new Map<string, number>()
  for (let i = 0; i < normalized.length; i += 1) {
    rankByKey.set(normalized[i]!, i)
  }
  const ordered = repos
    .map((repo, index) => ({
      repo,
      index,
      rank: rankByKey.get(getCanonicalProjectOrderKey(repo))
    }))
    .sort((a, b) => {
      if (a.rank === undefined && b.rank === undefined) {
        return a.index - b.index
      }
      if (a.rank === undefined) {
        return 1
      }
      if (b.rank === undefined) {
        return -1
      }
      return a.rank - b.rank || a.index - b.index
    })
    .map(({ repo }) => repo)
  return sameArrayElements(ordered, repos) ? repos : ordered
}

export function applyRepoOrder(
  repos: readonly Repo[],
  manualOrder: readonly ManualRepoOrderEntry[] | null | undefined,
  canonicalOrder: readonly string[] | null | undefined
): readonly Repo[] {
  const manualOrdered = applyManualRepoOrder(repos, manualOrder)
  const finalOrdered = applyCanonicalProjectOrder(manualOrdered, canonicalOrder)
  return sameArrayElements(finalOrdered, repos) ? repos : finalOrdered
}

/**
 * O(n) partial-order merge: reorders visible entries inside their existing slots while
 * preserving unseen entries and placing new entries adjacent to their visible neighbors.
 */
export function mergeCanonicalProjectOrder(
  existingOrder: readonly string[],
  visibleOrderedKeys: readonly string[]
): string[] {
  // Do not silently truncate inputs before callers enforce MAX_CANONICAL_PROJECT_ORDER_ENTRIES.
  const existing = normalizeCanonicalProjectOrder(existingOrder, Number.POSITIVE_INFINITY)
  const visible = normalizeCanonicalProjectOrder(visibleOrderedKeys, Number.POSITIVE_INFINITY)
  if (visible.length === 0) {
    return existing
  }
  if (existing.length === 0) {
    return visible
  }

  const existingSet = new Set(existing)
  const visibleSet = new Set(visible)
  const visibleInExisting = visible.filter((key) => existingSet.has(key))

  if (visibleInExisting.length === 0) {
    return [...existing, ...visible]
  }

  let slotCursor = 0
  const slotted = existing.map((key) =>
    visibleSet.has(key) ? visibleInExisting[slotCursor++]! : key
  )

  const beforeFirstAnchor: string[] = []
  const afterAnchor = new Map<string, string[]>()
  let lastAnchor: string | null = null
  const firstAnchor = visibleInExisting[0]!

  for (const key of visible) {
    if (existingSet.has(key)) {
      lastAnchor = key
      continue
    }
    if (lastAnchor === null) {
      beforeFirstAnchor.push(key)
    } else {
      const bucket = afterAnchor.get(lastAnchor)
      if (bucket) {
        bucket.push(key)
      } else {
        afterAnchor.set(lastAnchor, [key])
      }
    }
  }

  const merged: string[] = []
  for (const key of slotted) {
    if (key === firstAnchor && beforeFirstAnchor.length > 0) {
      merged.push(...beforeFirstAnchor)
    }
    merged.push(key)
    const trailing = afterAnchor.get(key)
    if (trailing) {
      merged.push(...trailing)
    }
  }
  return merged
}

export function canonicalProjectOrdersEqual(
  left: readonly string[],
  right: readonly string[]
): boolean {
  return sameArrayElements(left, right)
}

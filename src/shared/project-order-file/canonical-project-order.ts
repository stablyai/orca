import type { ManualRepoOrderEntry } from '../ui-chrome/ui-chrome-types'
import type { Repo } from '../repository/repo-types'
import { applyManualRepoOrder } from '../repository/manual-repo-order'
import {
  getProjectIdentityKey,
  isHostLocalProjectId
} from '../project/host-setup/project-host-setup-projection'

export const PROJECT_ORDER_FILE_VERSION = 1
export const MAX_CANONICAL_PROJECT_ORDER_ENTRIES = 10_000
export const MAX_CANONICAL_PROJECT_ORDER_KEY_LENGTH = 512

export type ProjectOrderFileState = {
  exists: boolean
  projects: readonly string[]
}

export type CanonicalProjectOrderRepo = Pick<
  Repo,
  'id' | 'kind' | 'displayName' | 'upstream' | 'repoIcon' | 'gitRemoteIdentity'
>

const FOLDER_KEY_PREFIX = 'folder:'
const LOCAL_KEY_PREFIX = 'local:'

export function normalizeCanonicalProjectOrderKey(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const normalized = value.trim().toLowerCase()
  if (!normalized || normalized.length > MAX_CANONICAL_PROJECT_ORDER_KEY_LENGTH) {
    return null
  }
  return normalized
}

export function normalizeCanonicalProjectOrder(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (result.length >= MAX_CANONICAL_PROJECT_ORDER_ENTRIES) {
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
    return identityKey.toLowerCase()
  }
  const normalizedName = repo.displayName.trim().toLowerCase()
  if (normalizedName) {
    const prefix = repo.kind === 'folder' ? FOLDER_KEY_PREFIX : LOCAL_KEY_PREFIX
    return `${prefix}${normalizedName}`
  }
  return identityKey.toLowerCase()
}

export function extractCanonicalProjectOrderKeys(
  repos: readonly CanonicalProjectOrderRepo[]
): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const repo of repos) {
    const key = normalizeCanonicalProjectOrderKey(getCanonicalProjectOrderKey(repo))
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    keys.push(key)
  }
  return keys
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
  return ordered.every((repo, index) => repo === repos[index]) ? repos : ordered
}

export function applyRepoOrder(
  repos: readonly Repo[],
  manualOrder: readonly ManualRepoOrderEntry[] | null | undefined,
  canonicalOrder: readonly string[] | null | undefined
): readonly Repo[] {
  const manualOrdered = applyManualRepoOrder(repos, manualOrder)
  return applyCanonicalProjectOrder(manualOrdered, canonicalOrder)
}

/**
 * Merges a machine's visible project order into the global canonical order without
 * dropping entries absent from this machine, preserving relative order of all unseen entries.
 */
export function mergeCanonicalProjectOrder(
  existingOrder: readonly string[],
  visibleOrderedKeys: readonly string[]
): string[] {
  const existing = normalizeCanonicalProjectOrder(existingOrder)
  const visible = normalizeCanonicalProjectOrder(visibleOrderedKeys)
  if (visible.length === 0) {
    return existing
  }
  if (existing.length === 0) {
    return visible
  }

  const existingSet = new Set(existing)
  const visibleSet = new Set(visible)
  const visibleInExisting = visible.filter((key) => existingSet.has(key))

  let slotCursor = 0
  const merged = existing.map((key) =>
    visibleSet.has(key) ? visibleInExisting[slotCursor++]! : key
  )

  for (let i = 0; i < visible.length; i += 1) {
    const key = visible[i]!
    if (existingSet.has(key)) {
      continue
    }
    let inserted = false
    for (let prev = i - 1; prev >= 0; prev -= 1) {
      const prevIdx = merged.indexOf(visible[prev]!)
      if (prevIdx !== -1) {
        merged.splice(prevIdx + 1, 0, key)
        inserted = true
        break
      }
    }
    if (!inserted) {
      for (let next = i + 1; next < visible.length; next += 1) {
        const nextIdx = merged.indexOf(visible[next]!)
        if (nextIdx !== -1) {
          merged.splice(nextIdx, 0, key)
          inserted = true
          break
        }
      }
    }
    if (!inserted) {
      merged.push(key)
    }
    existingSet.add(key)
  }

  return merged
}

export function canonicalProjectOrdersEqual(
  left: readonly string[],
  right: readonly string[]
): boolean {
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

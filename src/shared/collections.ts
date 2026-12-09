import type { Collection } from './collection-types'
import { createNonSecureContextUuid } from './identifiers/non-secure-context-uuid'

export function normalizeCollectionName(name: string, fallback = 'Untitled collection'): string {
  const trimmed = name.trim()
  return trimmed.length > 0 ? trimmed : fallback
}

export function createCollection(input: {
  name: string
  order: number
  color?: string | null
  now?: number
}): Collection {
  const now = input.now ?? Date.now()
  return {
    id: createNonSecureContextUuid(),
    name: normalizeCollectionName(input.name),
    color: input.color ?? null,
    isCollapsed: false,
    order: input.order,
    createdAt: now,
    updatedAt: now
  }
}

export function normalizeCollections(value: unknown): Collection[] {
  if (!Array.isArray(value)) {
    return []
  }
  // Why: Array.isArray narrows to any[]; unknown keeps every field behind its typeof check.
  const candidates: readonly unknown[] = value
  const collections: Collection[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue
    }
    const raw: Partial<Record<keyof Collection, unknown>> = candidate
    if (typeof raw.id !== 'string' || raw.id.length === 0 || seen.has(raw.id)) {
      continue
    }
    seen.add(raw.id)
    const now = Date.now()
    collections.push({
      id: raw.id,
      name: normalizeCollectionName(typeof raw.name === 'string' ? raw.name : ''),
      color: typeof raw.color === 'string' ? raw.color : null,
      isCollapsed: raw.isCollapsed === true,
      order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : 0,
      createdAt:
        typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
      updatedAt:
        typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now
    })
  }
  return sortCollectionsByOrder(collections)
}

export function sortCollectionsByOrder(collections: readonly Collection[]): Collection[] {
  return [...collections].sort(
    (left, right) => left.order - right.order || left.name.localeCompare(right.name)
  )
}

export function getNextCollectionOrder(collections: readonly Collection[]): number {
  let max = -1
  for (const collection of collections) {
    if (Number.isFinite(collection.order)) {
      max = Math.max(max, collection.order)
    }
  }
  return max + 1
}

/** Membership after an add/move gesture: exclusive (feature worktrees) moves; non-exclusive
 *  (main worktrees, shared infrastructure) appends. */
export function assignCollectionMembership(
  ids: readonly string[] | undefined,
  collectionId: string,
  options: { exclusive: boolean }
): string[] {
  if (options.exclusive || !ids) {
    return [collectionId]
  }
  return ids.includes(collectionId) ? [...ids] : [...ids, collectionId]
}

/** Data-layer guard: a feature worktree keeps only its last membership, main worktrees keep many;
 *  [] passes through so "remove from every collection" still blanks. */
export function clampExclusiveCollectionMembership(
  meta: { collectionIds?: string[] },
  isMainWorktree: boolean
): void {
  if (!isMainWorktree && meta.collectionIds && meta.collectionIds.length > 1) {
    meta.collectionIds = meta.collectionIds.slice(-1)
  }
}

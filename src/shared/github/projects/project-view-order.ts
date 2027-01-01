import type { GitHubProjectSettings } from './project-types'

export const MAX_PROJECT_VIEW_ORDER_PROJECTS = 100
export const MAX_PROJECT_VIEW_ORDER_VIEWS = 128
export const MAX_PROJECT_VIEW_ORDER_KEY_LENGTH = 512
export const MAX_PROJECT_VIEW_ORDER_ID_LENGTH = 512

export type ProjectViewDropPlacement = 'before' | 'after'

export type ProjectViewTabSlotBounds = {
  viewId: string
  left: number
  right: number
}

export type ProjectViewTabDropTarget = {
  viewId: string
  placement: ProjectViewDropPlacement
}

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isValidProjectOrderKey(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= MAX_PROJECT_VIEW_ORDER_KEY_LENGTH &&
    !FORBIDDEN_RECORD_KEYS.has(key)
  )
}

function normalizeProjectViewOrderIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const ids = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue
    }
    const trimmed = entry.trim()
    if (trimmed.length === 0 || trimmed.length > MAX_PROJECT_VIEW_ORDER_ID_LENGTH) {
      continue
    }
    ids.add(trimmed)
    if (ids.size >= MAX_PROJECT_VIEW_ORDER_VIEWS) {
      break
    }
  }
  return [...ids]
}

export function normalizeProjectViewOrderByProject(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const result: Record<string, string[]> = {}
  let count = 0
  for (const [rawKey, rawIds] of Object.entries(value)) {
    const key = rawKey.trim()
    if (!isValidProjectOrderKey(key)) {
      continue
    }
    const ids = normalizeProjectViewOrderIds(rawIds)
    if (ids.length === 0) {
      continue
    }
    result[key] = ids
    count += 1
    if (count >= MAX_PROJECT_VIEW_ORDER_PROJECTS) {
      break
    }
  }
  return result
}

export function normalizeGitHubProjectSettings(
  settings: GitHubProjectSettings,
  options?: { fallbackViewOrderByProject?: Record<string, string[]> }
): GitHubProjectSettings {
  const rawViewOrder =
    settings.viewOrderByProject !== undefined
      ? settings.viewOrderByProject
      : options?.fallbackViewOrderByProject
  return {
    ...settings,
    viewOrderByProject: normalizeProjectViewOrderByProject(rawViewOrder)
  }
}

export function orderProjectViews<T extends { id: string }>(
  views: readonly T[],
  savedViewIds: readonly string[] | undefined
): T[] {
  if (!savedViewIds || savedViewIds.length === 0 || views.length <= 1) {
    return [...views]
  }
  const viewsById = new Map<string, T>()
  for (const view of views) {
    viewsById.set(view.id, view)
  }
  const ordered: T[] = []
  const seen = new Set<string>()
  for (const id of savedViewIds) {
    if (seen.has(id)) {
      continue
    }
    const view = viewsById.get(id)
    if (!view) {
      continue
    }
    seen.add(id)
    ordered.push(view)
  }
  for (const view of views) {
    if (!seen.has(view.id)) {
      ordered.push(view)
    }
  }
  return ordered
}

export function hasCustomProjectViewOrder<T extends { id: string }>(
  views: readonly T[],
  savedViewIds: readonly string[] | undefined
): boolean {
  if (!savedViewIds || savedViewIds.length === 0 || views.length <= 1) {
    return false
  }
  const ordered = orderProjectViews(views, savedViewIds)
  return ordered.some((view, index) => view.id !== views[index]?.id)
}

export function reorderProjectViewIds(
  orderedViewIds: readonly string[],
  draggedViewId: string,
  targetViewId: string,
  placement: ProjectViewDropPlacement
): string[] {
  if (draggedViewId === targetViewId) {
    return [...orderedViewIds]
  }
  if (!orderedViewIds.includes(draggedViewId) || !orderedViewIds.includes(targetViewId)) {
    return [...orderedViewIds]
  }
  const remaining = orderedViewIds.filter((id) => id !== draggedViewId)
  const nextTargetIndex = remaining.indexOf(targetViewId)
  if (nextTargetIndex === -1) {
    return [...orderedViewIds]
  }
  const insertAt = placement === 'after' ? nextTargetIndex + 1 : nextTargetIndex
  remaining.splice(insertAt, 0, draggedViewId)
  return remaining
}

export function moveProjectViewIdByOffset(
  orderedViewIds: readonly string[],
  viewId: string,
  offset: -1 | 1
): string[] {
  const index = orderedViewIds.indexOf(viewId)
  const targetId = index === -1 ? undefined : orderedViewIds[index + offset]
  if (targetId === undefined) {
    return [...orderedViewIds]
  }
  return reorderProjectViewIds(orderedViewIds, viewId, targetId, offset < 0 ? 'before' : 'after')
}

export function resolveProjectViewStripDropTarget(
  tabSlots: readonly ProjectViewTabSlotBounds[],
  clientX: number
): ProjectViewTabDropTarget | null {
  if (tabSlots.length === 0) {
    return null
  }
  for (const slot of tabSlots) {
    if (clientX < (slot.left + slot.right) / 2) {
      return { viewId: slot.viewId, placement: 'before' }
    }
  }
  const lastSlot = tabSlots.at(-1)
  return lastSlot ? { viewId: lastSlot.viewId, placement: 'after' } : null
}

function sameViewIdOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function sameViewIdSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  const rightSet = new Set(right)
  return left.every((id) => rightSet.has(id))
}

/** Uses an in-flight local order only while it still describes the exact same set of views. */
export function resolveActiveProjectViewOrder(
  renderedViewIds: readonly string[],
  pendingViewIds: readonly string[] | null
): readonly string[] {
  if (!pendingViewIds || !sameViewIdSet(renderedViewIds, pendingViewIds)) {
    return renderedViewIds
  }
  return pendingViewIds
}

/** Clears a pending order once props catch up or the project/view set changes. */
export function reconcilePendingProjectViewOrder(
  renderedViewIds: readonly string[],
  pendingViewIds: readonly string[] | null
): string[] | null {
  if (
    !pendingViewIds ||
    sameViewIdOrder(renderedViewIds, pendingViewIds) ||
    !sameViewIdSet(renderedViewIds, pendingViewIds)
  ) {
    return null
  }
  return [...pendingViewIds]
}

export function withProjectViewOrderUpdate(
  previous: Record<string, string[]> | undefined,
  projectKey: string,
  nextOrderedViewIds: readonly string[] | null,
  apiViews?: readonly { id: string }[]
): Record<string, string[]> {
  const normalizedPrevious = normalizeProjectViewOrderByProject(previous)
  const key = projectKey.trim()
  if (!isValidProjectOrderKey(key)) {
    return normalizedPrevious
  }
  const next: Record<string, string[]> = { ...normalizedPrevious }
  delete next[key]
  if (nextOrderedViewIds === null) {
    return next
  }
  const cleaned = normalizeProjectViewOrderIds(nextOrderedViewIds)
  if (
    cleaned.length === 0 ||
    (apiViews !== undefined && !hasCustomProjectViewOrder(apiViews, cleaned))
  ) {
    return next
  }
  const entries = Object.entries(next)
  const bounded =
    entries.length >= MAX_PROJECT_VIEW_ORDER_PROJECTS
      ? Object.fromEntries(entries.slice(-(MAX_PROJECT_VIEW_ORDER_PROJECTS - 1)))
      : next
  bounded[key] = cleaned
  return bounded
}

export function sameProjectViewOrderRecord(
  left: Record<string, string[]> | undefined,
  right: Record<string, string[]> | undefined
): boolean {
  const normalizedLeft = normalizeProjectViewOrderByProject(left)
  const normalizedRight = normalizeProjectViewOrderByProject(right)
  const leftKeys = Object.keys(normalizedLeft)
  const rightKeys = Object.keys(normalizedRight)
  if (leftKeys.length !== rightKeys.length) {
    return false
  }
  for (const key of leftKeys) {
    const leftIds = normalizedLeft[key]
    const rightIds = normalizedRight[key]
    if (!leftIds || !rightIds || leftIds.length !== rightIds.length) {
      return false
    }
    for (let index = 0; index < leftIds.length; index += 1) {
      if (leftIds[index] !== rightIds[index]) {
        return false
      }
    }
  }
  return true
}

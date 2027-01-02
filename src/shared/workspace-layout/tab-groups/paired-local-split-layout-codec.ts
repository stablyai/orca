// Pure schema, sanitization, snapshotting, and hydration for per-device paired split layouts.

import { isPlainRecord } from '../../validation/plain-record'
import type { PublishedWorkspaceLayout } from '../published-layout/workspace-layout-published'
import {
  buildSplitNode,
  findClosedGroupSuccessorId,
  removeGroupLayoutLeaf,
  replaceLeaf
} from './tab-group-layout-tree'
import type { TabGroup, TabGroupLayoutNode, TabGroupSplitDirection } from './tab-types'

const MAX_SPLIT_TREE_DEPTH = 32
const DEFAULT_SPLIT_RATIO = 0.5

export type PairedLocalSplitGroup = {
  id: string
  tabIds: string[]
  activeTabId?: string | null
  recentTabIds?: string[]
}

export type PairedLocalSplitLayout = {
  groups: PairedLocalSplitGroup[]
  groupLayout?: TabGroupLayoutNode
  activeGroupId?: string | null
  updatedAt: number
  accessedAt?: number
}

function isSplitDirection(value: unknown): value is TabGroupSplitDirection {
  return value === 'horizontal' || value === 'vertical'
}

function sanitizeSplitRatio(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1
    ? value
    : DEFAULT_SPLIT_RATIO
}

function sanitizeLayoutNode(
  raw: unknown,
  seenGroupIds: Set<string>,
  depth: number
): TabGroupLayoutNode | null {
  if (depth > MAX_SPLIT_TREE_DEPTH || !isPlainRecord(raw)) {
    return null
  }
  if (raw.type === 'leaf') {
    if (
      typeof raw.groupId !== 'string' ||
      raw.groupId.length === 0 ||
      seenGroupIds.has(raw.groupId)
    ) {
      return null
    }
    seenGroupIds.add(raw.groupId)
    return { type: 'leaf', groupId: raw.groupId }
  }
  if (raw.type !== 'split' || !isSplitDirection(raw.direction)) {
    return null
  }
  const first = sanitizeLayoutNode(raw.first, seenGroupIds, depth + 1)
  const second = sanitizeLayoutNode(raw.second, seenGroupIds, depth + 1)
  if (first && second) {
    return {
      type: 'split',
      direction: raw.direction,
      first,
      second,
      ratio: sanitizeSplitRatio(raw.ratio)
    }
  }
  return first ?? second
}

/** Validate, sanitize ratios, bound depth, and deduplicate leaves in a split tree. */
export function sanitizeTabGroupLayoutNode(raw: unknown): TabGroupLayoutNode | null {
  return sanitizeLayoutNode(raw, new Set(), 0)
}

function parseStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

function parseLocalGroup(raw: unknown): PairedLocalSplitGroup | null {
  if (!isPlainRecord(raw) || typeof raw.id !== 'string' || raw.id.length === 0) {
    return null
  }
  const tabIds = parseStringList(raw.tabIds)
  const recentTabIds = parseStringList(raw.recentTabIds)
  const activeTabId =
    typeof raw.activeTabId === 'string' && raw.activeTabId.length > 0
      ? raw.activeTabId
      : raw.activeTabId === null
        ? null
        : undefined
  return {
    id: raw.id,
    tabIds,
    ...(activeTabId !== undefined ? { activeTabId } : {}),
    ...(recentTabIds.length > 0 ? { recentTabIds } : {})
  }
}

/** Parse one persisted local split layout entry; returns null when damaged or empty. */
export function parsePairedLocalSplitLayout(raw: unknown): PairedLocalSplitLayout | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.groups)) {
    return null
  }
  const seenGroupIds = new Set<string>()
  const seenTabIds = new Set<string>()
  const groups: PairedLocalSplitGroup[] = []
  for (const entry of raw.groups) {
    const parsed = parseLocalGroup(entry)
    if (!parsed || seenGroupIds.has(parsed.id)) {
      continue
    }
    seenGroupIds.add(parsed.id)
    const tabIds = parsed.tabIds.filter((id) => {
      if (seenTabIds.has(id)) {
        return false
      }
      seenTabIds.add(id)
      return true
    })
    const tabSet = new Set(tabIds)
    const recentTabIds = (parsed.recentTabIds ?? []).filter((id) => tabSet.has(id))
    const activeTabId =
      parsed.activeTabId && tabSet.has(parsed.activeTabId)
        ? parsed.activeTabId
        : (tabIds[0] ?? null)
    groups.push({
      id: parsed.id,
      tabIds,
      activeTabId,
      recentTabIds
    })
  }
  if (groups.length === 0) {
    return null
  }
  const groupLayout = sanitizeTabGroupLayoutNode(raw.groupLayout) ?? undefined
  const activeGroupId =
    typeof raw.activeGroupId === 'string' && seenGroupIds.has(raw.activeGroupId)
      ? raw.activeGroupId
      : groups[0]!.id
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0
  const accessedAt =
    typeof raw.accessedAt === 'number' && Number.isFinite(raw.accessedAt)
      ? raw.accessedAt
      : undefined
  return {
    groups,
    ...(groupLayout ? { groupLayout } : {}),
    activeGroupId,
    updatedAt,
    ...(accessedAt !== undefined ? { accessedAt } : {})
  }
}

/** Capture a persistable local split layout from renderer tab-group store slices. */
export function snapshotLocalSplitLayoutFromGroups(
  groups: readonly TabGroup[],
  groupLayout: TabGroupLayoutNode | undefined,
  activeGroupId: string | null | undefined,
  now = Date.now()
): PairedLocalSplitLayout {
  const seenTabs = new Set<string>()
  const capturedGroups: PairedLocalSplitGroup[] = groups.map((group) => {
    const tabIds = group.tabOrder.filter((id) => {
      if (seenTabs.has(id)) {
        return false
      }
      seenTabs.add(id)
      return true
    })
    const tabSet = new Set(tabIds)
    const recentTabIds = (group.recentTabIds ?? []).filter((id) => tabSet.has(id))
    const activeTabId =
      group.activeTabId && tabSet.has(group.activeTabId) ? group.activeTabId : (tabIds[0] ?? null)
    return { id: group.id, tabIds, activeTabId, recentTabIds }
  })
  const sanitizedTree = sanitizeTabGroupLayoutNode(groupLayout) ?? undefined
  const groupIds = new Set(capturedGroups.map((group) => group.id))
  const resolvedActive =
    activeGroupId && groupIds.has(activeGroupId) ? activeGroupId : (capturedGroups[0]?.id ?? null)
  return {
    groups: capturedGroups,
    ...(sanitizedTree ? { groupLayout: sanitizedTree } : {}),
    activeGroupId: resolvedActive,
    updatedAt: now
  }
}

/** Seed a persistable local split layout from a server-published workspace layout. */
export function snapshotLocalSplitLayoutFromPublished(
  published: PublishedWorkspaceLayout | undefined,
  now = Date.now()
): PairedLocalSplitLayout | null {
  if (!published || published.groups.length === 0) {
    return null
  }
  const sanitizedTree = sanitizeTabGroupLayoutNode(published.groupLayout) ?? undefined
  return {
    groups: published.groups.map((group) => ({
      id: group.id,
      tabIds: [...group.tabIds],
      activeTabId: group.tabIds[0] ?? null,
      recentTabIds: group.tabIds[0] ? [group.tabIds[0]] : []
    })),
    ...(sanitizedTree ? { groupLayout: sanitizedTree } : {}),
    activeGroupId: published.groups[0]!.id,
    updatedAt: now
  }
}

/** Convert a persisted local split layout into renderer tab-group objects for snapshot hydration. */
export function hydratePairedLocalSplitGroups(
  saved: PairedLocalSplitLayout,
  worktreeId: string
): { groups: TabGroup[]; layout: TabGroupLayoutNode | null; activeGroupId: string | null } {
  return {
    groups: saved.groups.map((group) => ({
      id: group.id,
      worktreeId,
      tabOrder: [...group.tabIds],
      activeTabId: group.activeTabId ?? group.tabIds[0] ?? null,
      recentTabIds: group.recentTabIds ? [...group.recentTabIds] : []
    })),
    layout: saved.groupLayout ?? null,
    activeGroupId: saved.activeGroupId ?? saved.groups[0]?.id ?? null
  }
}

function fallbackTreeForGroupIds(groupIds: readonly string[]): TabGroupLayoutNode {
  let tree: TabGroupLayoutNode = { type: 'leaf', groupId: groupIds[0]! }
  for (let index = 1; index < groupIds.length; index += 1) {
    tree = {
      type: 'split',
      direction: 'horizontal',
      first: tree,
      second: { type: 'leaf', groupId: groupIds[index]! },
      ratio: DEFAULT_SPLIT_RATIO
    }
  }
  return tree
}

/** Insert a new empty split group beside `split.besideGroupId` in a local split layout. */
export function insertEmptySplitGroupInLocalSplitLayout(
  localLayout: PairedLocalSplitLayout,
  groupId: string,
  split: { besideGroupId: string; direction: 'left' | 'right' | 'up' | 'down' },
  now = Date.now()
): { layout: PairedLocalSplitLayout; created: boolean } {
  if (
    !groupId ||
    localLayout.groups.some((group) => group.id === groupId) ||
    !localLayout.groups.some((group) => group.id === split.besideGroupId)
  ) {
    return { layout: localLayout, created: false }
  }
  const splitDirection: TabGroupSplitDirection =
    split.direction === 'left' || split.direction === 'right' ? 'horizontal' : 'vertical'
  const position = split.direction === 'left' || split.direction === 'up' ? 'first' : 'second'
  const replacement = buildSplitNode(split.besideGroupId, groupId, splitDirection, position)
  const baseTree =
    localLayout.groupLayout ?? fallbackTreeForGroupIds(localLayout.groups.map((group) => group.id))
  const nextTree = replaceLeaf(baseTree, split.besideGroupId, replacement)
  return {
    created: true,
    layout: {
      groups: [
        ...localLayout.groups,
        { id: groupId, tabIds: [], activeTabId: null, recentTabIds: [] }
      ],
      groupLayout: nextTree,
      activeGroupId: localLayout.activeGroupId,
      updatedAt: now
    }
  }
}

/** Remove `groupId` from a local split layout only when it is still empty and not the sole group. */
export function removeEmptySplitGroupFromLocalSplitLayout(
  localLayout: PairedLocalSplitLayout,
  groupId: string,
  now = Date.now()
): { layout: PairedLocalSplitLayout; removed: boolean } {
  if (localLayout.groups.length <= 1) {
    return { layout: localLayout, removed: false }
  }
  const target = localLayout.groups.find((group) => group.id === groupId)
  if (!target || target.tabIds.length > 0) {
    return { layout: localLayout, removed: false }
  }
  const nextGroups = localLayout.groups.filter((group) => group.id !== groupId)
  const nextTree = localLayout.groupLayout
    ? (removeGroupLayoutLeaf(localLayout.groupLayout, groupId) ?? undefined)
    : undefined
  const survivingIds = new Set(nextGroups.map((group) => group.id))
  const successor =
    localLayout.activeGroupId === groupId && localLayout.groupLayout
      ? findClosedGroupSuccessorId(localLayout.groupLayout, groupId)
      : null
  const activeGroupId =
    localLayout.activeGroupId && survivingIds.has(localLayout.activeGroupId)
      ? localLayout.activeGroupId
      : successor && survivingIds.has(successor)
        ? successor
        : nextGroups[0]!.id
  return {
    removed: true,
    layout: {
      groups: nextGroups,
      ...(nextTree ? { groupLayout: nextTree } : {}),
      activeGroupId,
      updatedAt: now
    }
  }
}

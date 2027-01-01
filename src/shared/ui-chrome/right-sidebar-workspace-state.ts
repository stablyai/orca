import { isPlainRecord } from '../validation/plain-record'
import type { RightSidebarTab } from './ui-chrome-types'
import {
  clampSidebarWidth,
  MAX_RIGHT_SIDEBAR_WIDTH,
  parseRightSidebarTab
} from './window-chrome-ui-state'

/** What a workspace last showed in the right sidebar: open or closed, its tab and its width. */
export type RightSidebarWorkspaceState = {
  open: boolean
  tab?: RightSidebarTab
  width?: number
}

const UNSAFE_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** One workspace's saved state; an entry without a boolean open is unusable, bad tab or width parts are dropped. */
export function parseRightSidebarWorkspaceState(
  value: unknown
): RightSidebarWorkspaceState | undefined {
  if (!isPlainRecord(value) || typeof value.open !== 'boolean') {
    return undefined
  }
  const tab = parseRightSidebarTab(value.tab)
  const width = clampSidebarWidth(value.width, MAX_RIGHT_SIDEBAR_WIDTH)
  return {
    open: value.open,
    ...(tab !== undefined ? { tab } : {}),
    ...(width !== undefined ? { width } : {})
  }
}

/** Keeps only well-formed per-workspace entries; anything else becomes an empty map. */
export function normalizeRightSidebarStateByWorktree(
  value: unknown
): Record<string, RightSidebarWorkspaceState> {
  if (!isPlainRecord(value)) {
    return {}
  }
  const out: Record<string, RightSidebarWorkspaceState> = {}
  for (const [worktreeId, raw] of Object.entries(value)) {
    if (!worktreeId || UNSAFE_RECORD_KEYS.has(worktreeId)) {
      continue
    }
    const state = parseRightSidebarWorkspaceState(raw)
    if (state !== undefined) {
      out[worktreeId] = state
    }
  }
  return out
}

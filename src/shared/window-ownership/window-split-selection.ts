import type { WorkspaceVisibleTabType } from '../workspace-layout/tab-groups/tab-types'

/** A tab window's selection in the workspace it shares; the workspace's owner keeps the desktop record's. */
export type WindowSplitSelection = {
  readonly activeGroupId: string | null
  readonly activeTabId: string | null
  readonly activeTabType: WorkspaceVisibleTabType | null
  readonly activeFileId: string | null
  readonly activeBrowserTabId: string | null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function nullableId(value: unknown): string | null | undefined {
  if (value === null) {
    return null
  }
  return isNonEmptyString(value) ? value : undefined
}

const VISIBLE_TAB_TYPES: ReadonlySet<string> = new Set<WorkspaceVisibleTabType>([
  'terminal',
  'editor',
  'agent-session',
  'browser',
  'simulator'
])

export function parseSplitSelection(raw: unknown): WindowSplitSelection | null {
  if (!isPlainObject(raw)) {
    return null
  }
  const activeGroupId = nullableId(raw.activeGroupId)
  const activeTabId = nullableId(raw.activeTabId)
  const activeFileId = nullableId(raw.activeFileId)
  const activeBrowserTabId = nullableId(raw.activeBrowserTabId)
  const activeTabType =
    raw.activeTabType === null
      ? null
      : typeof raw.activeTabType === 'string' && VISIBLE_TAB_TYPES.has(raw.activeTabType)
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked against VISIBLE_TAB_TYPES.
          (raw.activeTabType as WorkspaceVisibleTabType)
        : undefined
  if (
    activeGroupId === undefined ||
    activeTabId === undefined ||
    activeTabType === undefined ||
    activeFileId === undefined ||
    activeBrowserTabId === undefined
  ) {
    return null
  }
  return { activeGroupId, activeTabId, activeTabType, activeFileId, activeBrowserTabId }
}

/** The split in front. The layout records each split's own tab; the other fields stay for older builds. */
export function splitSelectionOf(activeGroupId: string): WindowSplitSelection {
  return {
    activeGroupId,
    activeTabId: null,
    activeTabType: null,
    activeFileId: null,
    activeBrowserTabId: null
  }
}

export function cloneSplitSelection(split: WindowSplitSelection): WindowSplitSelection {
  return {
    activeGroupId: split.activeGroupId,
    activeTabId: split.activeTabId,
    activeTabType: split.activeTabType,
    activeFileId: split.activeFileId,
    activeBrowserTabId: split.activeBrowserTabId
  }
}

// Changed layout-field keys for pass-through `runtime:*` partition saves/patches.
// Kept in `shared/` so `window-save-view.ts` never imports main-only persistence modules into web typecheck.

import { structuralValuesEqual } from '../../collections/structural-value-equality'
import type { WorkspaceSessionEntriesPatch } from '../../workspace-session/workspace-session-entries-patch'
import { isWorkspaceSessionRecord } from '../../workspace-session/workspace-session-host-records'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../workspace-session/workspace-session-state-types'
import { isLayoutSessionField } from './workspace-layout-beside'
import type { TouchedSessionRecords } from './workspace-layout-record-patch'

type RuntimeLayoutFieldKind = 'record' | 'workspace-claim' | 'none' | 'whole'

const RUNTIME_LAYOUT_FIELD_KIND: Readonly<Record<string, RuntimeLayoutFieldKind>> = {
  tabsByWorktree: 'record',
  terminalLayoutsByTabId: 'record',
  openFilesByWorktree: 'record',
  browserTabsByWorktree: 'record',
  clientHostedBrowserPagesByWorktree: 'workspace-claim',
  unifiedTabs: 'record',
  tabGroups: 'record',
  tabGroupLayouts: 'record',
  defaultTerminalTabsAppliedByWorktreeId: 'workspace-claim',
  sleepingAgentSessionsByPaneKey: 'record',
  terminalPtyIncarnationsByPaneKey: 'record',
  terminalTopologyRevisionByRepoId: 'none',
  terminalSurfaceTombstonesByPaneKey: 'whole',
  closedTerminalTabTombstonesByTabId: 'record',
  closedTerminalPanesByPaneKey: 'record'
}

function recordOf(value: unknown, key: string): unknown {
  return isWorkspaceSessionRecord(value) ? value[key] : undefined
}

export function isEmptyOptionalRecord(value: unknown): boolean {
  return value === undefined || (isWorkspaceSessionRecord(value) && Object.keys(value).length === 0)
}

/** The keys a window reported changing in a field it sent as entries; null when it sent the field whole. */
export function reportedKeys(
  entries: WorkspaceSessionEntriesPatch | undefined,
  field: string
): string[] | null {
  const changes = recordOf(entries?.entries, field)
  if (Object.hasOwn(isWorkspaceSessionRecord(entries?.fields) ? entries.fields : {}, field)) {
    return null
  }
  const set = recordOf(changes, 'set')
  const remove = recordOf(changes, 'remove')
  return isWorkspaceSessionRecord(set) &&
    Array.isArray(remove) &&
    remove.every((key) => typeof key === 'string')
    ? [...Object.keys(set), ...remove]
    : null
}

export function collectRecordDiffKeys(
  prevRecord: Readonly<Record<string, unknown>> | undefined,
  nextRecord: Readonly<Record<string, unknown>> | undefined,
  compareValues: boolean
): string[] {
  const diff: string[] = []
  if (prevRecord) {
    for (const key of Object.keys(prevRecord)) {
      if (!nextRecord || !Object.hasOwn(nextRecord, key)) {
        diff.push(key)
      } else if (compareValues && !structuralValuesEqual(prevRecord[key], nextRecord[key])) {
        diff.push(key)
      }
    }
  }
  if (nextRecord) {
    for (const key of Object.keys(nextRecord)) {
      if (!prevRecord || !Object.hasOwn(prevRecord, key)) {
        diff.push(key)
      }
    }
  }
  return diff
}

/**
 * Changed layout-field keys for a pass-through `runtime:*` partition save or patch; null when a
 * whole-partition layout field (e.g. legacy surface tombstones) changed and only a whole load is exact.
 */
export function runtimePassThroughTouched(
  stored: WorkspaceSessionState,
  next: WorkspaceSessionPatch,
  entries?: WorkspaceSessionEntriesPatch,
  isFullSave = false
): TouchedSessionRecords | null {
  const touched: TouchedSessionRecords = new Map()
  const storedFields: Readonly<Record<string, unknown>> = stored
  const nextFields: Readonly<Record<string, unknown>> = next
  const fieldNames = isFullSave
    ? new Set([...Object.keys(storedFields), ...Object.keys(nextFields)])
    : Object.keys(nextFields)
  for (const field of fieldNames) {
    if (!isLayoutSessionField(field)) {
      continue
    }
    const kind: RuntimeLayoutFieldKind = RUNTIME_LAYOUT_FIELD_KIND[field] ?? 'whole'
    if (kind === 'none') {
      continue
    }
    const prevValue = storedFields[field]
    const nextValue = nextFields[field]
    if (prevValue === nextValue) {
      continue
    }
    const reported = entries ? reportedKeys(entries, field) : null
    if (reported !== null) {
      if (kind === 'whole') {
        if (reported.length === 0) {
          continue
        }
        return null
      }
      if (reported.length > 0) {
        touched.set(field, new Set(reported))
      }
      continue
    }
    if (kind === 'whole') {
      if (
        (isEmptyOptionalRecord(prevValue) && isEmptyOptionalRecord(nextValue)) ||
        structuralValuesEqual(prevValue, nextValue)
      ) {
        continue
      }
      return null
    }
    const prevRecord = isWorkspaceSessionRecord(prevValue) ? prevValue : undefined
    const nextRecord = isWorkspaceSessionRecord(nextValue) ? nextValue : undefined
    if ((prevValue !== undefined && !prevRecord) || (nextValue !== undefined && !nextRecord)) {
      return null
    }
    const keys = collectRecordDiffKeys(prevRecord, nextRecord, kind !== 'workspace-claim')
    if (keys.length > 0) {
      touched.set(field, new Set(keys))
    }
  }
  return touched
}

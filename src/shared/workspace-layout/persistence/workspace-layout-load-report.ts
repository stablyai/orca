// Report stored-to-next-save differences field by field using the disk-field tables.

import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import type { DiskTable } from './workspace-layout-disk-fields'
import { editorFileKey } from '../editor-tabs/workspace-layout-editor-tab-file'
import { collectLayoutLeafIdsInOrder } from '../terminal-topology/terminal-pane-tree'
import { paneKeyOf } from '../workspace-layout-model'

export type LayoutLoadChange = {
  /** A disk-field table name (workspace-layout-disk-fields.ts). */
  table: string
  /** Workspace key and record id, or the record's own map key. */
  record: string
  /** `*` when the whole record is added or dropped; `$order` for a list's order. */
  field: string
  before: unknown
  after: unknown
}

type DiskRecord = Record<string, unknown>
export type DiskRecords = Record<DiskTable, Map<string, DiskRecord>>

// Absent maps read as empty because the Serializer always writes them.
function sortedKeys(map: Record<string, unknown> | undefined): string[] {
  return Object.keys(map ?? {}).sort()
}

export function diskRecords(session: WorkspaceSessionState): DiskRecords {
  const table = () => new Map<string, DiskRecord>()
  const records: DiskRecords = {
    row: table(),
    terminalEntry: table(),
    entry: table(),
    group: table(),
    layout: table(),
    file: table(),
    browser: table(),
    sleeping: table(),
    incarnation: table(),
    closedTab: table(),
    session: table()
  }
  const listOrder = (table: DiskTable, key: string, ids: string[]) =>
    records[table].set(`${key}|$order`, { $order: ids })
  const rowIds = new Set<string>()
  const worktreeIds = new Set<string>()
  for (const [key, rows] of Object.entries(session.tabsByWorktree ?? {})) {
    listOrder(
      'row',
      key,
      rows.map((row) => row.id)
    )
    for (const row of rows) {
      rowIds.add(row.id)
      worktreeIds.add(row.worktreeId)
      records.row.set(`${key}|${row.id}`, row)
    }
  }
  for (const [key, entries] of Object.entries(session.unifiedTabs ?? {})) {
    listOrder(
      'entry',
      key,
      entries.map((entry) => entry.id)
    )
    for (const entry of entries) {
      worktreeIds.add(entry.worktreeId)
      const table = entry.contentType === 'terminal' ? 'terminalEntry' : 'entry'
      records[table].set(`${key}|${entry.id}`, entry)
    }
  }
  for (const [key, groups] of Object.entries(session.tabGroups ?? {})) {
    listOrder(
      'group',
      key,
      groups.map((group) => group.id)
    )
    groups.forEach((group) => records.group.set(`${key}|${group.id}`, group))
  }
  for (const [key, files] of Object.entries(session.openFilesByWorktree ?? {})) {
    files.forEach((file) => records.file.set(`${key}|${editorFileKey(file)}`, file))
  }
  for (const [key, tabs] of Object.entries(session.browserTabsByWorktree ?? {})) {
    tabs.forEach((tab) => records.browser.set(`${key}|${tab.id}`, tab))
  }
  // Records the Loader cannot place in a workspace are carried whole, as one session field.
  const unowned: Record<string, unknown> = {}
  const paneKeys = new Set<string>()
  for (const [tabId, layout] of Object.entries(session.terminalLayoutsByTabId ?? {})) {
    if (rowIds.has(tabId)) {
      records.layout.set(tabId, layout)
      collectLayoutLeafIdsInOrder(layout.root).forEach((id) => paneKeys.add(paneKeyOf(tabId, id)))
    } else {
      unowned[tabId] = layout
    }
  }
  const unplacedSleeping: Record<string, unknown> = {}
  for (const [paneKey, record] of Object.entries(session.sleepingAgentSessionsByPaneKey ?? {})) {
    if (paneKeys.has(paneKey)) {
      records.sleeping.set(paneKey, record)
    } else {
      unplacedSleeping[paneKey] = record
    }
  }
  const unplacedIncarnations: Record<string, unknown> = {}
  for (const [paneKey, id] of Object.entries(session.terminalPtyIncarnationsByPaneKey ?? {})) {
    if (paneKeys.has(paneKey)) {
      records.incarnation.set(paneKey, { incarnationId: id })
    } else {
      unplacedIncarnations[paneKey] = id
    }
  }
  const unplacedClosed: Record<string, unknown> = {}
  for (const [tabId, record] of Object.entries(session.closedTerminalTabTombstonesByTabId ?? {})) {
    if (worktreeIds.has(record.worktreeId)) {
      records.closedTab.set(tabId, record)
    } else {
      unplacedClosed[tabId] = record
    }
  }
  records.session.set('session', {
    ...session,
    tabsByWorktree: sortedKeys(session.tabsByWorktree),
    unifiedTabs: sortedKeys(session.unifiedTabs),
    tabGroups: sortedKeys(session.tabGroups),
    openFilesByWorktree: sortedKeys(session.openFilesByWorktree),
    browserTabsByWorktree: sortedKeys(session.browserTabsByWorktree),
    terminalLayoutsByTabId: unowned,
    sleepingAgentSessionsByPaneKey: unplacedSleeping,
    terminalPtyIncarnationsByPaneKey: unplacedIncarnations,
    closedTerminalTabTombstonesByTabId: unplacedClosed
  })
  return records
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** JSON with object keys sorted, so key order is not a change. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (!isJsonRecord(inner)) {
      return inner
    }
    const keys = Object.keys(inner)
    if (keys.length <= 1) {
      return inner
    }
    keys.sort()
    const sorted: Record<string, unknown> = Object.create(null)
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!
      sorted[key] = inner[key]
    }
    return sorted
  })
}

/** Deep equality where key order and undefined-valued keys do not count, matching `stableJson`. */
export function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) {
      return false
    }
    for (let i = 0; i < left.length; i++) {
      const av: unknown = left[i] === undefined ? null : left[i]
      const bv: unknown = right[i] === undefined ? null : right[i]
      if (!sameJson(av, bv)) {
        return false
      }
    }
    return true
  }
  if (!isJsonRecord(left) || !isJsonRecord(right)) {
    return false
  }
  let leftCount = 0
  for (const key in left) {
    if (!Object.hasOwn(left, key)) {
      continue
    }
    const av = left[key]
    if (av === undefined) {
      continue
    }
    leftCount++
    if (!Object.hasOwn(right, key) || !sameJson(av, right[key])) {
      return false
    }
  }
  let rightCount = 0
  for (const key in right) {
    if (Object.hasOwn(right, key) && right[key] !== undefined) {
      rightCount++
    }
  }
  return leftCount === rightCount
}

/** Deep equality on two JSON objects, ignoring top-level keys in `excluded`. */
export function sameJsonExcluding(
  left: unknown,
  right: unknown,
  excluded: ReadonlySet<string>
): boolean {
  if (left === right) {
    return true
  }
  if (!isJsonRecord(left) || !isJsonRecord(right)) {
    return false
  }
  let leftCount = 0
  for (const key in left) {
    if (!Object.hasOwn(left, key) || excluded.has(key) || left[key] === undefined) {
      continue
    }
    leftCount++
    if (!Object.hasOwn(right, key) || !sameJson(left[key], right[key])) {
      return false
    }
  }
  let rightCount = 0
  for (const key in right) {
    if (Object.hasOwn(right, key) && !excluded.has(key) && right[key] !== undefined) {
      rightCount++
    }
  }
  return leftCount === rightCount
}

export function diffStoredSession(
  stored: WorkspaceSessionState,
  saved: WorkspaceSessionState
): LayoutLoadChange[] {
  const before = diskRecords(stored)
  const after = diskRecords(saved)
  const changes: LayoutLoadChange[] = []
  const afterByTable = new Map(Object.entries(after))
  for (const [table, oldRecords] of Object.entries(before)) {
    const newRecords = afterByTable.get(table)!
    for (const record of new Set([...oldRecords.keys(), ...newRecords.keys()])) {
      const old = oldRecords.get(record)
      const next = newRecords.get(record)
      if (!old || !next) {
        if (stableJson(old) !== stableJson(next)) {
          changes.push({ table, record, field: '*', before: old, after: next })
        }
        continue
      }
      for (const field of new Set([...Object.keys(old), ...Object.keys(next)])) {
        if (stableJson(old[field]) !== stableJson(next[field])) {
          changes.push({ table, record, field, before: old[field], after: next[field] })
        }
      }
    }
  }
  return changes
}

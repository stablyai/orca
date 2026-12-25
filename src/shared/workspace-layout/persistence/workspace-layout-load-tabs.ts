import type { Tab } from '../tab-groups/tab-types'
import type { TerminalTab } from '../terminal-tab-types'
import type {
  LayoutContentTab,
  LayoutTerminalCreation,
  LayoutTerminalTab
} from '../workspace-layout-model'
import { pickStoredFields } from './stored-record-fields'
import { terminalTabOwnHostId } from '../editor-tabs/workspace-layout-tab-host'

const TERMINAL_CREATION_FIELDS = [
  'defaultTitle',
  'shellOverride',
  'forceHostRuntime',
  'startupCwd',
  'launchAgent'
] as const satisfies readonly (keyof LayoutTerminalCreation)[]

function contentFields(entry: Tab) {
  return {
    id: entry.id,
    entityId: entry.entityId,
    createdAt: entry.createdAt,
    customTitle: entry.customLabel,
    color: entry.color,
    ...pickStoredFields(entry, [
      'aiVaultTitle',
      'quickCommandLabel',
      'isPinned',
      'viewMode',
      'isPreview',
      'sourceControlOwnerHostId',
      'agentSessionAgent'
    ]),
    ...(entry.generatedLabel !== undefined ? { generatedTitle: entry.generatedLabel } : {})
  }
}

export function loadContentTab(
  entry: Tab & { contentType: LayoutContentTab['kind'] }
): LayoutContentTab {
  return { ...contentFields(entry), kind: entry.contentType }
}

/** Where both records name a field, the row wins: every runtime writer updates the row. */
export function loadTerminalTab(
  row: TerminalTab,
  entry: Tab | undefined
): Omit<LayoutTerminalTab, 'panes'> {
  const base = entry
    ? contentFields(entry)
    : { id: row.id, entityId: row.id, customTitle: null, color: null }
  const ownHostId = terminalTabOwnHostId(row.worktreeId, entry?.executionHostId)
  return {
    ...base,
    ...pickStoredFields(row, [
      'aiVaultTitle',
      'quickCommandLabel',
      'isPinned',
      'viewMode',
      'generatedTitle'
    ]),
    createdAt: row.createdAt,
    customTitle: row.customTitle,
    color: row.color,
    kind: 'terminal',
    terminal: {
      ...pickStoredFields(row, TERMINAL_CREATION_FIELDS),
      ...(ownHostId ? { executionHostId: ownHostId } : {})
    }
  }
}

/** Fold duplicate editor tabs within a group into the first tab in strip order, matching dedupeEditorTabsWithinGroups. */
export function duplicateEditorTabAliases(entries: readonly Tab[]): Map<string, string> {
  const aliases = new Map<string, string>()
  const kept = new Map<string, string>()
  const editors = entries
    .filter((entry) => entry.contentType === 'editor')
    .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
  for (const entry of editors) {
    const key = `${entry.groupId}\0${entry.entityId}`
    const first = kept.get(key)
    if (first === undefined) {
      kept.set(key, entry.id)
    } else if (first !== entry.id) {
      aliases.set(entry.id, first)
    }
  }
  return aliases
}

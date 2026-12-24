import {
  duplicateEditorTabKey,
  foldOrderedDuplicateEditorTabs
} from '../editor-tabs/duplicate-editor-tab-key'
import type { Tab } from '../tab-groups/tab-types'
import type { TerminalTab } from '../terminal-tab-types'
import type {
  LayoutContentTab,
  LayoutTerminalCreation,
  LayoutTerminalTab
} from '../workspace-layout-model'
import { pickStoredFields } from './stored-record-fields'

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
    terminal: pickStoredFields(row, TERMINAL_CREATION_FIELDS)
  }
}

/** Fold copies in a group into the first in strip order; pass hasTransientView to also fold transient copies. */
export function foldDuplicateEditorTabs(
  entries: readonly Tab[],
  hasTransientView?: (tab: Tab) => boolean
): { aliases: Map<string, string>; aliasedEntries: Set<Tab> } {
  const foldable = entries.filter((entry) =>
    hasTransientView ? duplicateEditorTabKey(entry) !== null : entry.contentType === 'editor'
  )
  const viewless = (tab: Tab): number =>
    hasTransientView && tab.contentType !== 'editor' && !hasTransientView(tab) ? 1 : 0
  foldable.sort(
    (a, b) => viewless(a) - viewless(b) || a.sortOrder - b.sortOrder || a.createdAt - b.createdAt
  )
  return foldOrderedDuplicateEditorTabs(foldable)
}

export function duplicateEditorTabAliases(
  entries: readonly Tab[],
  hasTransientView?: (tab: Tab) => boolean
): Map<string, string> {
  return foldDuplicateEditorTabs(entries, hasTransientView).aliases
}

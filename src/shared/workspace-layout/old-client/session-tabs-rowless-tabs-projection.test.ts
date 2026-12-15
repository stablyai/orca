// sessionTabsListNoRow must say exactly which editor-kind tabs the session.tabs projection lists no
// row for: a desktop closes those on the server's layout, the rest by session.tabs.close (#68892).
import { describe, expect, it } from 'vitest'
import type { DiffSource, EditorTabView } from '../../editor/views/editor-tab-view-types'
import type { TabContentType } from '../tab-groups/tab-types'
import type { LayoutEditorFile, LayoutTab, WorkspaceLayout } from '../workspace-layout-model'
import { publishWorkspaceLayout } from '../published-layout/workspace-layout-published'
import { sessionTabsListNoRow } from '../published-layout/session-tabs-rowless-tabs'
import { projectSessionTabs } from './old-client-session-tabs-projection'

const WS = 'repo::/worktree'
const FILE: LayoutEditorFile = {
  filePath: '/worktree/a.ts',
  relativePath: 'a.ts',
  language: 'typescript'
}

type Case = {
  name: string
  kind: Exclude<TabContentType, 'terminal'>
  view?: EditorTabView
  heldFile?: boolean
}

const DIFF_SOURCES: (DiffSource | undefined)[] = [
  'unstaged',
  'staged',
  'branch',
  'commit',
  'combined-all',
  'combined-uncommitted',
  'combined-branch',
  'combined-commit',
  undefined
]

/** Every editor-kind tab, each way the projection can treat it. */
const EDITOR_KIND_CASES = {
  editor: [
    { name: 'editor with its file held', kind: 'editor', heldFile: true },
    { name: 'editor whose file is not held', kind: 'editor' },
    {
      name: 'markdown preview whose file is not held',
      kind: 'editor',
      view: { mode: 'markdown-preview' }
    }
  ],
  diff: [
    ...DIFF_SOURCES.map((diffSource): Case => ({
      name: `diff of ${diffSource ?? 'no source'}`,
      kind: 'diff',
      view: diffSource ? { mode: 'diff', diffSource } : { mode: 'diff' }
    })),
    { name: 'diff with no view', kind: 'diff' },
    { name: 'diff showing an edit view', kind: 'diff', view: { mode: 'edit' } }
  ],
  'conflict-review': [
    { name: 'conflict review', kind: 'conflict-review', view: { mode: 'conflict-review' } }
  ],
  'git-graph': [{ name: 'Git Graph', kind: 'git-graph', view: { mode: 'git-graph' } }],
  'pull-request': [{ name: 'pull request', kind: 'pull-request', view: { mode: 'pull-request' } }],
  'check-details': [
    { name: 'check details', kind: 'check-details', view: { mode: 'check-details' } }
  ]
} satisfies Record<string, Case[]>

/** Kinds whose closes go by their own paths, never as a rowless editor tab. Keyed so a new kind
 *  fails to compile until it is placed here or above. */
const OTHER_KINDS: Record<Exclude<TabContentType, keyof typeof EDITOR_KIND_CASES>, true> = {
  terminal: true,
  browser: true,
  'agent-session': true,
  simulator: true,
  'file-explorer': true,
  room: true
}

function workspaceOf(testCase: Case): WorkspaceLayout {
  const tab: LayoutTab = {
    id: 'tab-1',
    kind: testCase.kind,
    entityId: FILE.filePath,
    createdAt: 1,
    customTitle: null,
    color: null
  }
  return {
    worktreeId: WS,
    tabs: [tab],
    groups: [{ id: 'group-1', tabOrder: [tab.id] }],
    ...(testCase.heldFile ? { editorFiles: [FILE] } : {}),
    ...(testCase.view ? { editorViews: { [tab.id]: { view: testCase.view, file: FILE } } } : {})
  }
}

function projectedRows(workspace: WorkspaceLayout): number {
  return projectSessionTabs(
    WS,
    workspace,
    { groups: {}, panes: {}, editorDrafts: {} },
    { tabLabels: {}, terminalRows: {}, browserTabs: {} },
    false
  ).tabs.length
}

function rowless(workspace: WorkspaceLayout): boolean {
  const published = publishWorkspaceLayout(workspace, 'local')
  return sessionTabsListNoRow(published.tabs[0]!, published)
}

function isOtherKind<T extends { kind: string }>(tab: T): tab is T & { kind: TabContentType } {
  return tab.kind in OTHER_KINDS
}

describe('sessionTabsListNoRow against the session.tabs projection', () => {
  it.each(Object.values(EDITOR_KIND_CASES).flat())('$name', (testCase: Case) => {
    const workspace = workspaceOf(testCase)
    expect(rowless(workspace)).toBe(projectedRows(workspace) === 0)
  })

  it.each(Object.keys(OTHER_KINDS))('never names a %s tab', (kind) => {
    const published = publishWorkspaceLayout(workspaceOf({ name: kind, kind: 'browser' }), 'local')
    const tab = published.tabs.map((entry) => ({ ...entry, kind })).find(isOtherKind)!
    expect(sessionTabsListNoRow(tab, published)).toBe(false)
  })
})

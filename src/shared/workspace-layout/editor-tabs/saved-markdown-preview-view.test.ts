import { expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../orca-profiles/constants'
import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import { parseWorkspaceSession } from '../../workspace-session/workspace-session-schema'
import { loadWorkspaceLayout } from '../persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../persistence/workspace-layout-save'
import type { LayoutEditorFile } from '../workspace-layout-model'
import type { LayoutEditorView } from './layout-editor-view'
import {
  savedMarkdownPreviewSource,
  savedMarkdownPreviewViews
} from './saved-markdown-preview-view'

const WORKTREE = 'repo::/work/app'

function restoredFile(
  sourceFileId: string,
  label: string,
  editorFiles: LayoutEditorFile[] = [],
  worktreeId = WORKTREE
) {
  const entityId = `markdown-preview::${sourceFileId}`
  const views = savedMarkdownPreviewViews(
    [{ id: 'tab', contentType: 'editor', entityId, label }],
    worktreeId,
    editorFiles
  )
  return views?.tab?.file
}

it('rebuilds a preview on its own host and path when its source tab is closed', () => {
  expect(restoredFile('/work/app/docs/a.md', 'docs/a.md (preview)')).toEqual({
    filePath: '/work/app/docs/a.md',
    relativePath: 'docs/a.md',
    language: 'markdown'
  })
  // A paired client's saved label can lack the path.
  const served = ownedEditorFileId('/work/app/docs/a.md', WORKTREE, 'server-1')
  expect(restoredFile(served, '')).toEqual({
    filePath: '/work/app/docs/a.md',
    relativePath: 'docs/a.md',
    language: 'markdown',
    runtimeEnvironmentId: 'server-1'
  })
  expect(
    restoredFile('C:\\work\\app\\docs\\a.md', 'docs/a.md (preview)', [], 'repo::C:\\work\\app')
  ).toMatchObject({ filePath: 'C:\\work\\app\\docs\\a.md', relativePath: 'docs/a.md' })
  expect(restoredFile('docs/a.md', 'docs/a.md (preview)')).toBeUndefined()
})

it('takes a saved preview’s host and workspace from its tab, never from the id’s older copy', () => {
  // A paired desktop's id keeps that desktop's server id; the renamed worktree's id keeps its old name.
  const entityId = `markdown-preview::${ownedEditorFileId('/etc/n.md', 'repo::/old', 'laptop-env')}`
  const view = { mode: 'markdown-preview' as const }
  const file = { filePath: '/etc/n.md', relativePath: '/etc/n.md', language: 'markdown' }
  const markdownPreviewSource = savedMarkdownPreviewSource({ view, file }, WORKTREE)
  const tab = { id: 'tab', contentType: 'editor' as const, entityId, label: '' }
  expect(
    savedMarkdownPreviewViews([{ ...tab, markdownPreviewSource }], WORKTREE, [])?.tab?.file
  ).toEqual(file)
  // An older build's save has only the id for its host.
  expect(savedMarkdownPreviewViews([tab], WORKTREE, [])?.tab?.file).toEqual({
    ...file,
    runtimeEnvironmentId: 'laptop-env'
  })
})

it('reads with the open source tab’s host, never a same-path file on another server', () => {
  const file = { filePath: '/etc/notes.md', relativePath: '/etc/notes.md', language: 'markdown' }
  const label = '/etc/notes.md (preview)'
  expect(
    restoredFile('/etc/notes.md', label, [{ ...file, externalSshTargetId: 'box' }])
  ).toMatchObject({ externalSshTargetId: 'box' })
  expect(
    restoredFile('/etc/notes.md', label, [{ ...file, runtimeEnvironmentId: 'server-1' }])
  ).toEqual(file)
  // Null is this computer; dropped, the preview reads the paired workspace's server instead.
  expect(restoredFile('/etc/notes.md', label, [{ ...file, runtimeEnvironmentId: null }])).toEqual({
    ...file,
    runtimeEnvironmentId: null
  })
})

it('keeps a closed-source preview’s owner, host and relative path through a save and restart', () => {
  const placement = 'folder:11111111-1111-4111-8111-111111111111'
  const previewOf = (file: LayoutEditorView['file']): LayoutEditorView => ({
    view: { mode: 'markdown-preview', markdownPreviewSourceFileId: file.filePath },
    file
  })
  const views: Record<string, LayoutEditorView> = {
    folder: previewOf({
      filePath: '/folder/docs/f.md',
      relativePath: 'docs/f.md',
      language: 'markdown'
    }),
    child: previewOf({
      worktreeId: 'repo::/folder/child',
      filePath: '/folder/child/docs/a.md',
      relativePath: 'docs/a.md',
      language: 'markdown'
    }),
    thisComputer: previewOf({
      filePath: '/me/n.md',
      relativePath: '/me/n.md',
      language: 'markdown',
      runtimeEnvironmentId: null,
      readOnly: true
    }),
    sshOutside: previewOf({
      filePath: '/etc/s.md',
      relativePath: '/etc/s.md',
      language: 'markdown',
      externalSshTargetId: 'box'
    })
  }
  const stored = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {
      [placement]: Object.entries(views).map(([id, { file }], sortOrder) => ({
        id,
        entityId: `markdown-preview::${file.filePath}`,
        groupId: 'group',
        worktreeId: placement,
        contentType: 'editor' as const,
        // A paired server never learns the label.
        label: '',
        customLabel: null,
        color: null,
        sortOrder,
        createdAt: 1
      }))
    },
    tabGroups: {
      [placement]: [
        {
          id: 'group',
          worktreeId: placement,
          activeTabId: null,
          tabOrder: Object.keys(views)
        }
      ]
    }
  }
  const live = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, stored, {
    ...nameBasedLoadContext(),
    editorViewsOf: () => views
  })
  const parsed = parseWorkspaceSession(JSON.parse(JSON.stringify(saveWorkspaceLayout(live))))
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const restarted = loadWorkspaceLayout(
    LOCAL_EXECUTION_HOST_ID,
    parsed.value,
    nameBasedLoadContext()
  )
  expect(restarted.layout.workspaces[placement]?.editorViews).toEqual(views)
  expect(restarted.changes).toEqual([])
})

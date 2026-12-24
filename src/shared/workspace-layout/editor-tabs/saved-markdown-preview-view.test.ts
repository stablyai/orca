import { expect, it } from 'vitest'
import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import type { LayoutEditorFile } from '../workspace-layout-model'
import { savedMarkdownPreviewViews } from './saved-markdown-preview-view'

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

it('reads with the open source tab’s host, never a same-path file on another server', () => {
  const file = { filePath: '/etc/notes.md', relativePath: '/etc/notes.md', language: 'markdown' }
  const label = '/etc/notes.md (preview)'
  expect(
    restoredFile('/etc/notes.md', label, [{ ...file, externalSshTargetId: 'box' }])
  ).toMatchObject({ externalSshTargetId: 'box' })
  expect(
    restoredFile('/etc/notes.md', label, [{ ...file, runtimeEnvironmentId: 'server-1' }])
  ).toEqual(file)
})

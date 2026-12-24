import { expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../orca-profiles/constants'
import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import type { PersistedOpenFile } from '../../workspace-session/workspace-session-state-types'
import type { WorkspaceSessionPartitionId } from '../../workspace-session/teammate-homes-session-partition'
import {
  markdownPreviewFileId,
  markdownPreviewLabel
} from '../editor-tabs/markdown-preview-file-id'
import { restoreSavedMarkdownPreviews } from './restore-saved-markdown-previews'

const WORKTREE = 'repo::/work/app'
const FOLDER = 'folder:11111111-1111-4111-8111-111111111111'

function restored(
  worktreeId: string,
  entityId: string,
  options: {
    label?: string
    files?: PersistedOpenFile[]
    hostId?: WorkspaceSessionPartitionId
  } = {}
) {
  const { files = [], label = '', hostId = 'local' } = options
  const { session, views } = restoreSavedMarkdownPreviews(
    {
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {
        [worktreeId]: [entityId, ...files.map((file) => file.filePath)].map((id, sortOrder) => ({
          id: `tab-${sortOrder}`,
          entityId: id,
          groupId: 'group',
          worktreeId,
          contentType: 'editor' as const,
          label,
          customLabel: null,
          color: null,
          sortOrder,
          createdAt: 1
        }))
      },
      openFilesByWorktree: { [worktreeId]: files }
    },
    hostId
  )
  return {
    entityId: session.unifiedTabs![worktreeId]![0]!.entityId,
    view: views[worktreeId]?.['tab-0']
  }
}

it.each([
  [FOLDER, { worktreeId: FOLDER, filePath: '/folder/docs/f.md', relativePath: 'docs/f.md' }],
  [FOLDER, { worktreeId: 'repo::/folder/kid', filePath: '/folder/kid/k.md', relativePath: 'k.md' }],
  [FOLDER, { worktreeId: FOLDER, filePath: 'C:\\f\\docs\\a.md', relativePath: 'docs\\a.md' }],
  [
    WORKTREE,
    {
      worktreeId: WORKTREE,
      filePath: '/me/n.md',
      relativePath: '/me/n.md',
      runtimeEnvironmentId: null,
      readOnly: true
    }
  ],
  [
    WORKTREE,
    {
      worktreeId: WORKTREE,
      filePath: '/etc/s.md',
      relativePath: '/etc/s.md',
      runtimeEnvironmentId: null,
      externalSshTargetId: 'box'
    }
  ]
])('brings a closed-source preview in %s back on the document its id names: %j', (key, file) => {
  const id = markdownPreviewFileId(file)
  const { worktreeId, ...rest } = file
  expect(restored(key, id, { label: markdownPreviewLabel(file.relativePath) })).toEqual({
    entityId: id,
    view: {
      view: {
        mode: 'markdown-preview',
        markdownPreviewSourceFileId: ownedEditorFileId(file.filePath, worktreeId, null)
      },
      file: { ...rest, ...(worktreeId === key ? {} : { worktreeId }), language: 'markdown' }
    }
  })
})

it('names an older build’s bare-path preview by its workspace and follows its open source', () => {
  const path = '/work/app/docs/a.md'
  const owned = ownedEditorFileId(path, WORKTREE, null)
  const closed = restored(WORKTREE, `markdown-preview::${path}`)
  expect(closed.entityId).toBe(`markdown-preview::${owned}`)
  expect(closed.view?.view).toEqual({
    mode: 'markdown-preview',
    markdownPreviewSourceFileId: owned
  })
  const file = { filePath: path, relativePath: 'docs/a.md', worktreeId: WORKTREE, language: 'md' }
  const open = restored(WORKTREE, `markdown-preview::${path}`, { files: [file] })
  expect(open.view?.view).toEqual({ mode: 'markdown-preview', markdownPreviewSourceFileId: path })
  // A relative path names no document.
  expect(restored(WORKTREE, 'markdown-preview::docs/a.md').view).toBeUndefined()
})

it('reads a server id only where it means that server', () => {
  const id = `markdown-preview::${ownedEditorFileId('/work/app/a.md', WORKTREE, 'env-1')}`
  const file = { filePath: '/work/app/a.md', relativePath: 'a.md', language: 'markdown' }
  // On the server itself it is the paired desktop's own id for it.
  expect(restored(WORKTREE, id).view?.file).toEqual(file)
  expect(restored(WORKTREE, id, { hostId: 'runtime:env-1' }).view?.file).toEqual({
    ...file,
    runtimeEnvironmentId: 'env-1'
  })
})

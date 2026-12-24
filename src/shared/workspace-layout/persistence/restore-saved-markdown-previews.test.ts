import { expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../orca-profiles/constants'
import { ownedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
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
  options: { label?: string; hostId?: WorkspaceSessionPartitionId } = {}
) {
  const { label = '', hostId = 'local' } = options
  const { session, views } = restoreSavedMarkdownPreviews(
    {
      ...getDefaultWorkspaceSession(),
      unifiedTabs: {
        [worktreeId]: [
          {
            id: 'tab-0',
            entityId,
            groupId: 'group',
            worktreeId,
            contentType: 'editor',
            label,
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      }
    },
    hostId,
    { rootOf: () => undefined, idAt: () => undefined }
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

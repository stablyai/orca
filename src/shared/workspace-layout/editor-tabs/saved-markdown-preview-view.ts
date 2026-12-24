// A saved markdown preview tab has no file record: its id, label and source rebuild the document it shows.

import {
  isRuntimePathAbsolute,
  relativePathInsideRoot
} from '../../file-access/cross-platform-path'
import { parseWorkspaceKey } from '../../workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'
import { parseOwnedEditorFileId } from '../../workspace-session/workspace-session-pane-ownership'
import { pickStoredFields } from '../persistence/stored-record-fields'
import type { SavedMarkdownPreviewSource, Tab } from '../tab-groups/tab-types'
import type { LayoutEditorFile } from '../workspace-layout-model'
import type { LayoutEditorView } from './layout-editor-view'
import { createEditorTabFileResolver } from './workspace-layout-editor-tab-file'

export const MARKDOWN_PREVIEW_ID_PREFIX = 'markdown-preview::'
const PREVIEW_LABEL_SUFFIX = ' (preview)'

type SavedTab = Pick<Tab, 'id' | 'contentType' | 'entityId' | 'label' | 'markdownPreviewSource'>

/** What a preview's tab saves beside its id, even if empty: with it, the id no longer names the owner. */
export function savedMarkdownPreviewSource(
  editorView: LayoutEditorView | undefined,
  placementWorktreeId: string
): SavedMarkdownPreviewSource | undefined {
  if (editorView?.view.mode !== 'markdown-preview') {
    return undefined
  }
  const { file } = editorView
  return {
    ...(file.worktreeId && file.worktreeId !== placementWorktreeId
      ? { worktreeId: file.worktreeId }
      : {}),
    // Moves rewrite the id's path, never an absolute copy of it here.
    ...(file.relativePath !== file.filePath ? { relativePath: file.relativePath } : {}),
    ...pickStoredFields(file, ['runtimeEnvironmentId', 'externalSshTargetId', 'readOnly'])
  }
}

function savedRelativePath(label: string, filePath: string, worktreeId: string): string {
  const labelled = label.endsWith(PREVIEW_LABEL_SUFFIX)
    ? label.slice(0, -PREVIEW_LABEL_SUFFIX.length)
    : ''
  const comparable = (value: string): string => value.replaceAll('\\', '/')
  if (labelled && `/${comparable(filePath)}`.endsWith(`/${comparable(labelled)}`)) {
    return labelled
  }
  const root = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  return (root && relativePathInsideRoot(root, filePath)) || filePath
}

/** Each saved markdown preview tab's view, by tab id; undefined when the workspace has none. */
export function savedMarkdownPreviewViews(
  entries: readonly SavedTab[],
  worktreeId: string,
  editorFiles: readonly LayoutEditorFile[] | undefined
): Record<string, LayoutEditorView> | undefined {
  let views: Record<string, LayoutEditorView> | undefined
  let fileOf: ((fileId: string) => LayoutEditorFile | undefined) | undefined
  for (const entry of entries) {
    if (entry.contentType !== 'editor' || !entry.entityId?.startsWith(MARKDOWN_PREVIEW_ID_PREFIX)) {
      continue
    }
    const sourceFileId = entry.entityId.slice(MARKDOWN_PREVIEW_ID_PREFIX.length)
    const owned = parseOwnedEditorFileId(sourceFileId)
    fileOf ??= createEditorTabFileResolver({ worktreeId, tabs: entries, editorFiles })
    const shown = fileOf(sourceFileId)
    // A bare id names a file with no server; the same path on a server is another file.
    const source = owned || !shown?.runtimeEnvironmentId?.trim() ? shown : undefined
    const filePath = source?.filePath ?? owned?.filePath ?? sourceFileId
    if (!isRuntimePathAbsolute(filePath)) {
      continue
    }
    const saved = entry.markdownPreviewSource
    // Why only older saves: the id keeps a paired desktop's own server id, unknown on that server.
    const idRuntime = !saved && owned?.runtimeKey !== 'local' ? owned?.runtimeKey : undefined
    // Null is this computer; undefined is the workspace's host.
    const runtimeEnvironmentId = source ? source.runtimeEnvironmentId : idRuntime
    // The placement follows a move; an id's copy does not, and only a folder shows another's file.
    const idWorktreeId =
      !saved && parseWorkspaceKey(worktreeId)?.type === 'folder' ? owned?.worktreeId : undefined
    const ownerWorktreeId = saved?.worktreeId ?? idWorktreeId ?? worktreeId
    views ??= {}
    views[entry.id] = {
      view: { mode: 'markdown-preview', markdownPreviewSourceFileId: sourceFileId },
      file: {
        ...(ownerWorktreeId !== worktreeId ? { worktreeId: ownerWorktreeId } : {}),
        filePath,
        relativePath:
          source?.relativePath ?? savedRelativePath(entry.label ?? '', filePath, ownerWorktreeId),
        language: 'markdown',
        ...(runtimeEnvironmentId !== undefined ? { runtimeEnvironmentId } : {}),
        ...(source?.externalSshTargetId ? { externalSshTargetId: source.externalSshTargetId } : {}),
        ...(source?.readOnly ? { readOnly: true } : {}),
        ...saved
      }
    }
  }
  return views
}

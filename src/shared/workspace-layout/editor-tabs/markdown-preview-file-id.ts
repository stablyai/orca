// A markdown preview's id is its document's owned id, so a saved tab still names its workspace, host and path.

import { parseExecutionHostId, toSshExecutionHostId } from '../../execution-host/execution-host'
import {
  ownedEditorFileId,
  parseOwnedEditorFileId
} from '../../workspace-session/workspace-session-pane-ownership'
import type { Tab } from '../tab-groups/tab-types'
import type { LayoutEditorView } from './layout-editor-view'

export const MARKDOWN_PREVIEW_ID_PREFIX = 'markdown-preview::'

const PREVIEW_LABEL_SUFFIX = ' (preview)'

export function markdownPreviewLabel(relativePath: string): string {
  return `${relativePath}${PREVIEW_LABEL_SUFFIX}`
}

export function markdownPreviewLabelPath(label: string): string | null {
  return label.endsWith(PREVIEW_LABEL_SUFFIX) ? label.slice(0, -PREVIEW_LABEL_SUFFIX.length) : null
}

export function isMarkdownPreviewFileId(fileId: string): boolean {
  return fileId.startsWith(MARKDOWN_PREVIEW_ID_PREFIX)
}

export function isMarkdownPreviewTab(tab: Pick<Tab, 'contentType' | 'entityId'>): boolean {
  return tab.contentType === 'editor' && isMarkdownPreviewFileId(tab.entityId)
}

// Beside a server's id and `local`, which leaves the host to the workspace.
const THIS_COMPUTER = 'this-computer'
const THIS_COMPUTER_READ_ONLY = 'this-computer-read-only'
const HOST_AUTHORIZED_PATH_PREFIX = 'host-authorized-path:'

type PreviewFile = Omit<LayoutEditorView['file'], 'language'> & { worktreeId: string }
type PreviewHost = Pick<
  PreviewFile,
  'runtimeEnvironmentId' | 'externalSshTargetId' | 'readOnly' | 'hostAuthorizedPath'
> & {
  /** Another computer's file is never one of the workspace's, even at a path inside it. */
  outsideWorkspace?: true
}

export function markdownPreviewFileId(file: PreviewFile): string {
  const sshTargetId = file.externalSshTargetId?.trim()
  const thisComputer =
    file.readOnly === true && file.relativePath === file.filePath
      ? THIS_COMPUTER_READ_ONLY
      : file.runtimeEnvironmentId === null
        ? THIS_COMPUTER
        : undefined
  const host =
    file.runtimeEnvironmentId?.trim() ||
    (sshTargetId ? toSshExecutionHostId(sshTargetId) : thisComputer)
  const key = file.hostAuthorizedPath ? `${HOST_AUTHORIZED_PATH_PREFIX}${host ?? 'local'}` : host
  return `${MARKDOWN_PREVIEW_ID_PREFIX}${ownedEditorFileId(file.filePath, file.worktreeId, key)}`
}

function previewHost(key: string): PreviewHost {
  const scoped = key.startsWith(HOST_AUTHORIZED_PATH_PREFIX)
  const authority: PreviewHost = scoped ? { hostAuthorizedPath: true, outsideWorkspace: true } : {}
  const runtimeKey = scoped ? key.slice(HOST_AUTHORIZED_PATH_PREFIX.length) : key
  if (runtimeKey === 'local') {
    return authority
  }
  if (runtimeKey === THIS_COMPUTER) {
    return { ...authority, runtimeEnvironmentId: null }
  }
  if (runtimeKey === THIS_COMPUTER_READ_ONLY) {
    return { ...authority, runtimeEnvironmentId: null, readOnly: true, outsideWorkspace: true }
  }
  const host = parseExecutionHostId(runtimeKey)
  return host?.kind === 'ssh'
    ? {
        ...authority,
        runtimeEnvironmentId: null,
        externalSshTargetId: host.targetId,
        outsideWorkspace: true
      }
    : { ...authority, runtimeEnvironmentId: runtimeKey }
}

const ownerPrefix = (worktreeId: string): string =>
  `${MARKDOWN_PREVIEW_ID_PREFIX}editor:${encodeURIComponent(worktreeId)}:`

export function isMarkdownPreviewOwnedBy(fileId: string, worktreeId: string): boolean {
  return fileId.startsWith(ownerPrefix(worktreeId))
}

/** The id once `oldWorktreeId` is known as `newWorktreeId`; any other owner's id stays as it is. */
export function moveMarkdownPreviewOwner(
  fileId: string,
  oldWorktreeId: string,
  newWorktreeId: string
): string {
  return isMarkdownPreviewFileId(fileId) && isMarkdownPreviewOwnedBy(fileId, oldWorktreeId)
    ? `${ownerPrefix(newWorktreeId)}${fileId.slice(ownerPrefix(oldWorktreeId).length)}`
    : fileId
}

/** The document a preview's id names; null for a bare path, which older builds saved. */
export function parseMarkdownPreviewFileId(
  fileId: string
): { worktreeId: string; filePath: string; host: PreviewHost } | null {
  const owned = isMarkdownPreviewFileId(fileId)
    ? parseOwnedEditorFileId(fileId.slice(MARKDOWN_PREVIEW_ID_PREFIX.length))
    : null
  return (
    owned && {
      worktreeId: owned.worktreeId,
      filePath: owned.filePath,
      host: previewHost(owned.runtimeKey)
    }
  )
}

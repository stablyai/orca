// A markdown preview's id is its document's owned id, so a saved tab still names its workspace, host and path.

import {
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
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
const WORKSPACE_HOST_PREFIX = 'host:'

type PreviewFile = Omit<LayoutEditorView['file'], 'language'> & {
  worktreeId: string
  executionHostId?: ExecutionHostId
}
type PreviewHost = Pick<
  PreviewFile,
  'runtimeEnvironmentId' | 'externalSshTargetId' | 'readOnly'
> & {
  /** Another computer's file is never one of the workspace's, even at a path inside it. */
  outsideWorkspace?: true
}

function workspaceSshPreviewHostKey(
  executionHostId: ExecutionHostId | undefined
): string | undefined {
  const parsed = parseExecutionHostId(executionHostId)
  return parsed?.kind === 'ssh'
    ? `${WORKSPACE_HOST_PREFIX}${toSshExecutionHostId(parsed.targetId)}`
    : undefined
}

function previewExecutionHostId(key: string): ExecutionHostId | undefined {
  if (!key.startsWith(WORKSPACE_HOST_PREFIX)) {
    return undefined
  }
  const parsed = parseExecutionHostId(key.slice(WORKSPACE_HOST_PREFIX.length))
  return parsed?.kind === 'ssh' ? parsed.id : undefined
}

export function markdownPreviewFileId(file: PreviewFile): string {
  const sshTargetId = file.externalSshTargetId?.trim()
  const isReadOnlyOutsideWorkspace = file.readOnly === true && file.relativePath === file.filePath
  const thisComputer = isReadOnlyOutsideWorkspace
    ? THIS_COMPUTER_READ_ONLY
    : file.runtimeEnvironmentId === null
      ? THIS_COMPUTER
      : undefined
  const host =
    file.runtimeEnvironmentId?.trim() ||
    (sshTargetId
      ? toSshExecutionHostId(sshTargetId)
      : isReadOnlyOutsideWorkspace
        ? THIS_COMPUTER_READ_ONLY
        : (workspaceSshPreviewHostKey(file.executionHostId) ?? thisComputer))
  return `${MARKDOWN_PREVIEW_ID_PREFIX}${ownedEditorFileId(file.filePath, file.worktreeId, host)}`
}

function previewHost(key: string): PreviewHost {
  if (key === 'local') {
    return {}
  }
  if (key === THIS_COMPUTER) {
    return { runtimeEnvironmentId: null }
  }
  if (key === THIS_COMPUTER_READ_ONLY) {
    return { runtimeEnvironmentId: null, readOnly: true, outsideWorkspace: true }
  }
  if (previewExecutionHostId(key)) {
    return { runtimeEnvironmentId: null }
  }
  const host = parseExecutionHostId(key)
  return host?.kind === 'ssh'
    ? { runtimeEnvironmentId: null, externalSshTargetId: host.targetId, outsideWorkspace: true }
    : { runtimeEnvironmentId: key }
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
export function parseMarkdownPreviewFileId(fileId: string): {
  worktreeId: string
  filePath: string
  host: PreviewHost
  executionHostId?: ExecutionHostId
} | null {
  const owned = isMarkdownPreviewFileId(fileId)
    ? parseOwnedEditorFileId(fileId.slice(MARKDOWN_PREVIEW_ID_PREFIX.length))
    : null
  if (!owned) {
    return null
  }
  const executionHostId = previewExecutionHostId(owned.runtimeKey)
  return {
    worktreeId: owned.worktreeId,
    filePath: owned.filePath,
    host: previewHost(owned.runtimeKey),
    ...(executionHostId ? { executionHostId } : {})
  }
}

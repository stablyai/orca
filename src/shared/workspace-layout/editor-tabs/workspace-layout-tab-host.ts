import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { TabContentType } from '../tab-groups/tab-types'
import { ownedEditorSshExecutionHostId } from '../../workspace-session/workspace-session-pane-ownership'
import type { PersistedOpenFile } from '../../workspace-session/workspace-session-state-types'
import { editorTabFile } from './workspace-layout-editor-tab-file'

type FileOwner = Pick<
  PersistedOpenFile,
  'filePath' | 'externalSshTargetId' | 'runtimeEnvironmentId' | 'executionHostId'
>

/** The host a tab's file is on; undefined when the file belongs to another workspace, whose owner decides it. */
export function shownFileExecutionHostId(
  file: Omit<FileOwner, 'filePath'> & { worktreeId?: string },
  worktreeId: string,
  hostId: ExecutionHostId
): ExecutionHostId | undefined {
  if (file.externalSshTargetId) {
    return toSshExecutionHostId(file.externalSshTargetId)
  }
  if (file.runtimeEnvironmentId) {
    return toRuntimeExecutionHostId(file.runtimeEnvironmentId)
  }
  const sshHost = ownedEditorSshExecutionHostId(file.executionHostId)
  if (sshHost) {
    return sshHost
  }
  return (file.worktreeId ?? worktreeId) === worktreeId ? hostId : undefined
}

/** Editor tabs follow file ownership; all other tabs follow their partition. */
export function tabExecutionHostId(
  tab: { kind: TabContentType; entityId: string },
  workspace: {
    worktreeId: string
    tabs: readonly { entityId: string }[]
    editorFiles?: readonly FileOwner[]
  },
  hostId: ExecutionHostId
): ExecutionHostId {
  const file = tab.kind === 'editor' ? editorTabFile(workspace, tab.entityId) : undefined
  return (file && shownFileExecutionHostId(file, workspace.worktreeId, hostId)) ?? hostId
}

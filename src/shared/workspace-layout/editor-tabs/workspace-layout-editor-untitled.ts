import { applied, refuse, type Applied } from '../commands/workspace-layout-command-steps'
import { withWorkspace } from '../commands/workspace-layout-removal'
import { omitStoredFields } from '../persistence/stored-record-fields'
import type { CommandOf } from '../workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import { editorTabFile } from './workspace-layout-editor-tab-file'

/** Clears untitled status on a workspace's editor file record ("Keep name"). */
export function clearEditorFileUntitled(
  model: WorkspaceLayoutModel,
  command: CommandOf<'clearEditorFileUntitled'>
): Applied {
  const workspace = model.workspaces[command.workspace]
  if (!workspace) {
    return refuse('workspace_not_found')
  }
  const target = editorTabFile(workspace, command.fileId)
  if (!target) {
    return refuse('tab_not_found')
  }
  if (target.isUntitled === undefined && target.deleteUntouchedOnClose === undefined) {
    return applied(model)
  }
  const cleaned = omitStoredFields(target, ['isUntitled', 'deleteUntouchedOnClose'])
  return applied(
    withWorkspace(model, command.workspace, {
      ...workspace,
      editorFiles: workspace.editorFiles!.map((file) => (file === target ? cleaned : file))
    })
  )
}

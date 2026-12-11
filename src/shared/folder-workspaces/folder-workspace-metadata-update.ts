import type { FolderWorkspace } from './folder-workspace-types'
import type { WorkspaceAttachmentMutation } from '../workspace-attachments/workspace-attachment-mutation'
import type { DiffCommentBaseMutation } from '../file-review/diff-comment-mutation'

export type FolderWorkspaceMetadataUpdate = Partial<
  Pick<
    FolderWorkspace,
    | 'name'
    | 'folderPath'
    | 'linkedTask'
    | 'linkedItems'
    | 'linkedTaskSourceContext'
    | 'comment'
    | 'isArchived'
    | 'isUnread'
    | 'isPinned'
    | 'sortOrder'
    | 'manualOrder'
    | 'workspaceStatus'
    | 'tags'
    | 'createdWithAgent'
    | 'pendingFirstAgentMessageRename'
    | 'firstAgentMessageRenameError'
    | 'lastActivityAt'
    | 'smartTier'
    | 'smartAt'
    | 'lastTerminalUseAt'
    | 'diffComments'
    | 'externalConversations'
    | 'botOwner'
  >
> &
  WorkspaceAttachmentMutation &
  DiffCommentBaseMutation

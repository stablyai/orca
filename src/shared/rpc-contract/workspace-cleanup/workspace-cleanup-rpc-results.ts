import type { CodexHistoryDiskUsage } from '../../workspace-cleanup/codex-history-disk-usage'
import type {
  OldOrcaChatsDeletion,
  OldOrcaChatsPreview
} from '../../workspace-cleanup/old-orca-chats'
import type { OrcaChatHistoryDiskUsage } from '../../workspace-cleanup/orca-chat-history-disk-usage'
import type {
  WorkspaceCleanupApplyResult,
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport,
  WorkspaceCleanupRun
} from '../../workspace-cleanup/workspace-cleanup-run'
import type { WorkspaceCleanupScanResult } from '../../workspace-cleanup/workspace-cleanup'

export type WorkspaceCleanupRpcResults = {
  'workspaceCleanup.applyRules': WorkspaceCleanupApplyResult
  'workspaceCleanup.codexHistoryDiskUsage': CodexHistoryDiskUsage
  'workspaceCleanup.deleteOldOrcaChats': OldOrcaChatsDeletion
  'workspaceCleanup.oldOrcaChats': OldOrcaChatsPreview | null
  'workspaceCleanup.orcaChatHistoryDiskUsage': OrcaChatHistoryDiskUsage
  'workspaceCleanup.preview': WorkspaceCleanupPreview
  'workspaceCleanup.releaseCodexHistoryDiskUsage': { released: boolean }
  'workspaceCleanup.report': WorkspaceCleanupReport
  'workspaceCleanup.reportUnsavedEditors': { recorded: boolean }
  'workspaceCleanup.runNow': WorkspaceCleanupRun
  'workspaceCleanup.scan': WorkspaceCleanupScanResult
}

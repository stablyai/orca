import type { ConversationExport } from '../../ai-vault/contracts/ai-vault-conversation-transfer'
import type { AiVaultSessionTitlesResult } from '../../ai-vault/contracts/ai-vault-session-title'
import type { AiVaultListResult } from '../../ai-vault/contracts/ai-vault-types'
import type { AiVaultPrepareSessionResumeResult } from '../../ai-vault/resume/ai-vault-resume-preparation'

export type AiVaultRpcResults = {
  'aiVault.beginConversationImport': { uploadId: string }
  'aiVault.commitConversationImport': { sessionId: string }
  'aiVault.exportConversation': ConversationExport
  'aiVault.readConversationExport': { bytesBase64: string }
  'aiVault.listSessions': AiVaultListResult
  'aiVault.prepareSessionResume': AiVaultPrepareSessionResumeResult
  'aiVault.resolveSessionTitles': AiVaultSessionTitlesResult
}

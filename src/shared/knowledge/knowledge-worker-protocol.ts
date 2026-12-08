import type { KnowledgeMaintenanceInput } from './knowledge-maintenance'
import type { KnowledgeRelinkInput } from './knowledge-relink'
import type { KnowledgeUpload } from './knowledge-attachment'
import type { KnowledgeMemoryFlush } from './knowledge-memory-flush'
import type { KnowledgeAccessStamp } from './knowledge-access'
import type { KnowledgeConfigureInput } from './knowledge-binding'
import type { KnowledgeSavePageInput } from './knowledge-save'
import type { KnowledgeRememberInput } from './knowledge-remember'
import type { KnowledgeMutation } from './knowledge-mutation'
import type { KnowledgeRecovery } from './knowledge-recovery'
import type { KnowledgeQuery } from './knowledge-query'
import type { KnowledgeMemoryContextInput } from './knowledge-memory-context'

export type KnowledgeMemoryAudience =
  | { kind: 'owner-private'; botId: string; sessionId: string }
  | { kind: 'conversation'; botId: string; sessionId: string; sessionKey: string }
  | { kind: 'operator'; botId: string }

export type KnowledgeWorkerAuthority = {
  audience: KnowledgeMemoryAudience
  /** Host-owned flag: a revoked or aborted operation never releases data or publishes more files. */
  revocation: SharedArrayBuffer
  writesEnabled: boolean
  expectedBinding?: { vaultId: string; revision: number }
  expectedAccess?: KnowledgeAccessStamp
  memoryFlush?: KnowledgeMemoryFlush
}

export type KnowledgeWorkerCall = { registryDirectory: string } & (
  | { operation: 'configure'; input: KnowledgeConfigureInput }
  | { operation: 'maintenance'; input: KnowledgeMaintenanceInput }
  | { operation: 'authorization' | 'binding' | 'read'; input?: undefined }
  | { operation: 'savePage'; input: KnowledgeSavePageInput }
  | { operation: 'attach'; input: KnowledgeUpload }
  | { operation: 'attachPinned'; input: KnowledgeUpload; access: KnowledgeAccessStamp }
  | { operation: 'fileAuthorization' }
  | { operation: 'query'; input: KnowledgeQuery }
  | { operation: 'recordLocation'; input: { id: string; expectedHash: string } }
  | { operation: 'memoryContext'; input: KnowledgeMemoryContextInput }
  | { operation: 'remember'; input: KnowledgeRememberInput }
  | { operation: 'mutate'; input: KnowledgeMutation }
  | { operation: 'recover'; input: KnowledgeRecovery }
  | { operation: 'relink'; input: KnowledgeRelinkInput }
)
export type KnowledgeWorkerRequest = KnowledgeWorkerCall & {
  id: number
  authority: KnowledgeWorkerAuthority
}

export type KnowledgeWorkerResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }

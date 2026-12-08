import { knowledgeRelinkSchema } from '../knowledge/knowledge-relink'
import {
  agentMemoryReadSchema,
  agentMemorySearchSchema
} from '../agent-memory/agent-memory-provider'
import { knowledgeOpenRecordSchema } from '../knowledge/knowledge-record-location'
import { knowledgeUploadSchema, knowledgeAttachFileSchema } from '../knowledge/knowledge-attachment'
import {
  knowledgeRemoteChunkSchema,
  KNOWLEDGE_REMOTE_TRANSFER_BYTES
} from '../knowledge/knowledge-remote-protocol'
import { z } from 'zod'
import { knowledgeConfigureSchema } from '../knowledge/knowledge-binding'
import { knowledgeRememberSchema } from '../knowledge/knowledge-remember'
import { knowledgeSavePageSchema } from '../knowledge/knowledge-save'
import { knowledgeMutationSchema } from '../knowledge/knowledge-mutation'
import { knowledgeRecoverySchema } from '../knowledge/knowledge-recovery'
import { knowledgeQuerySchema } from '../knowledge/knowledge-query'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const KnowledgeContextParams = lazyZodSchema(() =>
  z.strictObject({ workspaceId: z.string().min(1).max(4096), input: z.null().optional() })
)
export const KnowledgeConfigureParams = lazyZodSchema(() =>
  z.strictObject({ workspaceId: z.string().min(1).max(4096), input: knowledgeConfigureSchema })
)
export const KnowledgeQueryParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId: z.string().min(1).max(4096),
    input: z.strictObject({ botId: z.string().min(1).max(200), query: knowledgeQuerySchema })
  })
)

export const KnowledgeSessionQueryParams = lazyZodSchema(() =>
  z.strictObject({ input: knowledgeQuerySchema })
)
export const KnowledgeSessionSaveParams = lazyZodSchema(() =>
  z.strictObject({ input: knowledgeSavePageSchema })
)

export const KnowledgeSessionRememberParams = lazyZodSchema(() =>
  z.strictObject({ input: knowledgeRememberSchema })
)

export const KnowledgeSessionMutationParams = lazyZodSchema(() =>
  z.strictObject({ input: knowledgeMutationSchema })
)
export const KnowledgeSessionRecoveryParams = lazyZodSchema(() =>
  z.strictObject({ input: knowledgeRecoverySchema })
)

export const KnowledgeRemoteReadCallParams = lazyZodSchema(() =>
  z.strictObject({
    callId: z.uuid(),
    offset: z.number().int().min(0).max(KNOWLEDGE_REMOTE_TRANSFER_BYTES)
  })
)
export const KnowledgeRemoteRespondParams = lazyZodSchema(() =>
  z.strictObject({ callId: z.uuid(), chunk: knowledgeRemoteChunkSchema })
)

export const KnowledgeRemoteRejectParams = lazyZodSchema(() =>
  z.strictObject({ callId: z.uuid(), error: z.string().min(1).max(4096) })
)

export const KnowledgeRemoteStatusParams = lazyZodSchema(() => z.strictObject({ callId: z.uuid() }))

export const KnowledgePreCompactParams = lazyZodSchema(() => z.strictObject({}))

export const KnowledgeSessionAttachParams = lazyZodSchema(() =>
  z.strictObject({ input: knowledgeUploadSchema })
)

export const KnowledgeSessionAttachFileParams = lazyZodSchema(() =>
  z.strictObject({ input: knowledgeAttachFileSchema })
)

export const KnowledgeOpenRecordParams = lazyZodSchema(() =>
  z.strictObject({ workspaceId: z.string().min(1).max(4096), input: knowledgeOpenRecordSchema })
)

export const AgentMemorySearchParams = lazyZodSchema(() =>
  z.strictObject({ input: agentMemorySearchSchema })
)
export const AgentMemoryReadParams = lazyZodSchema(() =>
  z.strictObject({ input: agentMemoryReadSchema })
)
export const AgentMemoryStatusParams = lazyZodSchema(() => z.strictObject({}))

export const KnowledgeSessionRelinkParams = lazyZodSchema(() =>
  z.strictObject({ input: knowledgeRelinkSchema })
)

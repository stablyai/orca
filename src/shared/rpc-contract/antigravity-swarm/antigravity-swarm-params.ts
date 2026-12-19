// Zod-validated RPC parameter contracts for Antigravity Swarm inspection methods.

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SessionId } from '../structured-agent-session/structured-agent-session-identifiers'

const MAX_FRAME_BYTES = 8 * 1024 * 1024

export const SwarmTargetParams = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('session'),
      sessionId: SessionId
    }),
    z.strictObject({
      kind: z.literal('terminal'),
      paneKey: z.string().min(1).max(256),
      conversationId: z.string().min(1).max(256).optional()
    })
  ])
)

export const AntigravitySwarmReadParams = lazyZodSchema(() =>
  z.strictObject({
    target: SwarmTargetParams,
    etag: z.string().min(1).max(128).optional(),
    tail: z.number().int().min(1).max(1000).optional(),
    sinceSeq: z.number().int().min(0).optional(),
    knownCount: z.number().int().min(0).optional(),
    rosterKey: z.string().min(1).max(128).optional(),
    includeRaw: z.boolean().optional()
  })
)

export const AntigravitySwarmMessagesParams = lazyZodSchema(() =>
  z.strictObject({
    target: SwarmTargetParams,
    rosterKey: z.string().min(1).max(128),
    before: z.number().int().min(1),
    beforeSeq: z.number().int().min(1),
    limit: z.number().int().min(1).max(500).optional(),
    fromSeq: z.number().int().min(1).optional()
  })
)

export const AntigravitySwarmMemberTranscriptParams = lazyZodSchema(() =>
  z.strictObject({
    target: SwarmTargetParams,
    memberName: z.string().min(1).max(128),
    limit: z.number().int().min(1).max(500).optional(),
    beforeStep: z.number().int().min(0).optional()
  })
)

export const AntigravitySwarmReadFrameParams = lazyZodSchema(() =>
  z.strictObject({
    target: SwarmTargetParams,
    framePath: z.string().min(1).max(4096),
    offset: z.number().int().min(0).max(MAX_FRAME_BYTES).optional(),
    maxBytes: z.number().int().min(0).max(MAX_FRAME_BYTES).optional()
  })
)

export const AntigravitySwarmSubscribeParams = lazyZodSchema(() =>
  z.strictObject({
    target: SwarmTargetParams,
    tail: z.number().int().min(1).max(1000).optional()
  })
)

export const AntigravitySwarmUnsubscribeParams = lazyZodSchema(() =>
  z.strictObject({
    subscriptionId: z.string().min(1).max(256)
  })
)

export type AntigravitySwarmReadInput = z.infer<typeof AntigravitySwarmReadParams>
export type AntigravitySwarmMessagesInput = z.infer<typeof AntigravitySwarmMessagesParams>
export type AntigravitySwarmMemberTranscriptInput = z.infer<
  typeof AntigravitySwarmMemberTranscriptParams
>
export type AntigravitySwarmReadFrameInput = z.infer<typeof AntigravitySwarmReadFrameParams>
export type AntigravitySwarmSubscribeInput = z.infer<typeof AntigravitySwarmSubscribeParams>
export type AntigravitySwarmUnsubscribeInput = z.infer<typeof AntigravitySwarmUnsubscribeParams>

export type {
  AntigravitySwarmFrameMimeType,
  AntigravitySwarmMemberTranscriptResult,
  AntigravitySwarmMessagesResult,
  AntigravitySwarmReadError,
  AntigravitySwarmReadFrameError,
  AntigravitySwarmReadFrameResult,
  AntigravitySwarmReadResult,
  AntigravitySwarmStreamEvent,
  SwarmTarget
} from '../../antigravity-swarm/antigravity-swarm-types'

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/**
 * A paired client that can fetch a reply larger than one frame in parts. Without it the host
 * answers `reply_too_large`; with it the host keeps the reply and answers `reply_staged`.
 */
export const RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY = 'rpc.staged-reply.v1' as const

export const RUNTIME_RPC_REPLY_STAGED_CODE = 'reply_staged'
export const RUNTIME_RPC_REPLY_TOO_LARGE_CODE = 'reply_too_large'
export const RUNTIME_RPC_READ_STAGED_REPLY_METHOD = 'rpc.readStagedReply'

/**
 * Runs the request it wraps and, when the reply is larger than one frame, answers `reply_in_parts`
 * to the caller itself. A phone's page asks this way: its app would join a `reply_staged` reply
 * and then cannot hand a joined reply above its own fixed limit on to the page.
 */
export const RUNTIME_RPC_CALL_IN_PARTS_METHOD = 'rpc.callInParts'
export const RUNTIME_RPC_REPLY_IN_PARTS_CODE = 'reply_in_parts'

// Same per-result cap as a This-device page's staged automation result.
export const RUNTIME_RPC_MAX_STAGED_REPLY_BYTES = 64 * 1024 * 1024

// Why: at most 3 UTF-8 bytes per UTF-16 unit of serialized JSON, so a part fits the 4 MiB reply.
export const RUNTIME_RPC_STAGED_REPLY_PART_CHARS = 1024 * 1024

/** The `reply_staged` error's data: the reply's serialized JSON is `length` UTF-16 units. */
// A UTF-16 unit is at least one UTF-8 byte, so a host can't make the reader keep more than the cap.
export const RuntimeRpcStagedReplyHandleSchema = lazyZodSchema(() =>
  z.object({
    replyId: z.string().min(1),
    length: z.number().int().positive().max(RUNTIME_RPC_MAX_STAGED_REPLY_BYTES),
    // Surrogate-safe part offsets allow new clients to fetch non-final parts in parallel; older clients ignore it.
    partOffsets: z
      .array(z.number().int().nonnegative().max(RUNTIME_RPC_MAX_STAGED_REPLY_BYTES))
      .max(Math.ceil(RUNTIME_RPC_MAX_STAGED_REPLY_BYTES / RUNTIME_RPC_STAGED_REPLY_PART_CHARS) + 2)
      .optional()
  })
)
export type RuntimeRpcStagedReplyHandle = z.infer<typeof RuntimeRpcStagedReplyHandleSchema>

export const RuntimeRpcCallInPartsParamsSchema = lazyZodSchema(() =>
  z.object({
    method: z.string().min(1),
    params: z.unknown().optional()
  })
)

export const RuntimeRpcReadStagedReplyParamsSchema = lazyZodSchema(() =>
  z.object({
    replyId: z.string(),
    offset: z.number().int().nonnegative()
  })
)
export type RuntimeRpcReadStagedReplyParams = z.infer<typeof RuntimeRpcReadStagedReplyParamsSchema>

export type RuntimeRpcStagedReplyPart = { text: string }

import { yieldToEventLoop } from '../../concurrency/event-loop-yield'
import {
  JsonTextStructureCapacityError,
  JsonTextStructureValidator
} from '../../json-stream/json-text-structure-limit'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../remote-runtime-memory-limits'
import { REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS } from './remote-runtime-request-frames'
import type { RuntimeRpcFailure, RuntimeRpcResponse } from '../rpc/runtime-rpc-envelope'
import { parseRuntimeRpcEnvelope } from '../rpc/runtime-rpc-envelope-parse'
import {
  RuntimeRpcStagedReplyHandleSchema,
  RUNTIME_RPC_MAX_STAGED_REPLY_BYTES,
  RUNTIME_RPC_REPLY_STAGED_CODE,
  RUNTIME_RPC_REPLY_TOO_LARGE_CODE,
  type RuntimeRpcReadStagedReplyParams,
  type RuntimeRpcStagedReplyPart
} from '../rpc/runtime-rpc-staged-reply'

// Why: single-frame replies (4 MiB) get 512K tokens (2x the 256K request cap = 8 B/token);
// staged replies carry up to 64 MiB (16x), so scale the reply budget proportionally to 8M tokens.
export const REMOTE_RUNTIME_STAGED_REPLY_JSON_STRUCTURE_LIMITS = {
  structuralTokens:
    2 *
    REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS.structuralTokens *
    (RUNTIME_RPC_MAX_STAGED_REPLY_BYTES / REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES),
  nestingDepth: REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS.nestingDepth
} as const

const PARSE_SLICE_CHARS = 2 * 1024 * 1024

// A reply over one slice scans, parses and returns in separate turns, so it never holds one for all three.
async function parseStagedReplyText(content: string): Promise<unknown> {
  const yieldIfLarge = () => (content.length > PARSE_SLICE_CHARS ? yieldToEventLoop() : undefined)
  const structure = new JsonTextStructureValidator(
    REMOTE_RUNTIME_STAGED_REPLY_JSON_STRUCTURE_LIMITS
  )
  for (let start = 0; start < content.length; start += PARSE_SLICE_CHARS) {
    structure.consume(content.slice(start, start + PARSE_SLICE_CHARS))
    await yieldIfLarge()
  }
  const parsed: unknown = JSON.parse(content)
  await yieldIfLarge()
  return parsed
}

// Cap in-flight parts at 2 so at most 1 frame queues in the relay's 8.25 MiB splice cap while another drains.
const MAX_PARALLEL_STAGED_PARTS = 2
// Fall back to sequential reads when a batch is slow so backpressured links avoid relay wedged timeouts.
const SLOW_STAGED_PART_BATCH_MS = 2_000

export type RuntimeRpcStagedReplyReadOptions = {
  /** Parses the joined reply; defaults to the reply structure budget. */
  parse?: (text: string) => unknown
  /** A longer reply answers `reply_too_large` without reading its parts. */
  maxLength?: number
  /** The error code that names a kept reply; `reply_staged` unless the caller asked to read parts itself. */
  code?: string
}

/** Swaps a `reply_staged` answer for the reply it names, read in parts; other answers pass through. */
export async function readRuntimeRpcStagedReply<TResult>(
  response: RuntimeRpcResponse<TResult>,
  readPart: (
    params: RuntimeRpcReadStagedReplyParams
  ) => Promise<RuntimeRpcResponse<RuntimeRpcStagedReplyPart>>,
  options: RuntimeRpcStagedReplyReadOptions = {}
): Promise<RuntimeRpcResponse<TResult>> {
  if (response.ok || response.error.code !== (options.code ?? RUNTIME_RPC_REPLY_STAGED_CODE)) {
    return response
  }
  const parsedHandle = RuntimeRpcStagedReplyHandleSchema.safeParse(response.error.data)
  if (!parsedHandle.success) {
    throw invalidStagedReply()
  }
  const handle = parsedHandle.data
  if (options.maxLength !== undefined && handle.length > options.maxLength) {
    return replyTooLarge(response)
  }
  const parts: string[] = []
  let offset = 0
  const knownOffsets = validatePartOffsets(handle.partOffsets, handle.length)
  if (knownOffsets && knownOffsets.length > 1) {
    // Hold back the final part so the host keeps replyId alive until earlier parts succeed.
    const nonFinal = knownOffsets.slice(0, -1)
    let batchSize = 1
    let cursor = 0
    let shifted = false
    while (cursor < nonFinal.length && !shifted) {
      const batch = nonFinal.slice(cursor, cursor + batchSize)
      cursor += batch.length
      const startedAt = performance.now()
      const responses = await Promise.all(
        batch.map((partOffset) => readPart({ replyId: handle.replyId, offset: partOffset }))
      )
      const elapsedMs = performance.now() - startedAt
      for (let index = 0; index < responses.length; index++) {
        const part = responses[index]!
        const requestedOffset = batch[index]!
        if (!part.ok) {
          return part
        }
        if (requestedOffset !== offset) {
          shifted = true
          break
        }
        const text = part.result?.text
        if (typeof text !== 'string' || text.length === 0 || offset + text.length > handle.length) {
          throw invalidStagedReply()
        }
        parts.push(text)
        offset += text.length
      }
      batchSize = elapsedMs >= SLOW_STAGED_PART_BATCH_MS ? 1 : MAX_PARALLEL_STAGED_PARTS
    }
  }
  while (offset < handle.length) {
    const part = await readPart({ replyId: handle.replyId, offset })
    if (!part.ok) {
      return part
    }
    const text = part.result?.text
    if (typeof text !== 'string' || text.length === 0 || offset + text.length > handle.length) {
      throw invalidStagedReply()
    }
    parts.push(text)
    offset += text.length
  }
  let raw: unknown
  try {
    raw = await (options.parse ?? parseStagedReplyText)(parts.join(''))
  } catch (error) {
    if (error instanceof JsonTextStructureCapacityError) {
      return replyTooLarge(response)
    }
    throw invalidStagedReply()
  }
  const parsed = parseRuntimeRpcEnvelope(raw)
  if (!parsed || '_keepalive' in parsed || parsed.id !== response.id) {
    throw invalidStagedReply()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the envelope is validated; its result type is the caller's claim, as for a one-frame reply.
  return parsed as RuntimeRpcResponse<TResult>
}

function validatePartOffsets(
  offsets: readonly number[] | undefined,
  length: number
): readonly number[] | null {
  if (!offsets || offsets.length === 0 || offsets[0] !== 0) {
    return null
  }
  for (let index = 1; index < offsets.length; index++) {
    const prev = offsets[index - 1]!
    const current = offsets[index]!
    if (current <= prev || current >= length) {
      return null
    }
  }
  return offsets
}

function replyTooLarge<TResult>(response: RuntimeRpcFailure): RuntimeRpcResponse<TResult> {
  return {
    id: response.id,
    ok: false,
    error: {
      code: RUNTIME_RPC_REPLY_TOO_LARGE_CODE,
      message: 'The result is larger than this client reads.'
    },
    ...(response._meta ? { _meta: response._meta } : {})
  }
}

function invalidStagedReply(): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(
    'invalid_runtime_response',
    'Remote Orca runtime returned an invalid staged reply.'
  )
}

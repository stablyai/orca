import * as z from 'zod'
import { AgentSessionSelectionSchema } from '../../agent-session/options/protocol/agent-session-execution-options'
import { Identifier } from './structured-agent-session-identifiers'
import { isStructuredAgentId } from '../../agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { MutationEnvelope } from './structured-agent-session-mutation-envelope'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isAgentSessionOptions } from '../../agent-session/lifecycle/agent-session-record'
import { measureUtf8ByteLength } from '../../text/utf8-byte-limits'

export const AgentSessionOptions = lazyZodSchema(() =>
  z.record(z.string(), z.string()).refine(isAgentSessionOptions)
)

export const MAX_PROMPT_BYTES = 256 * 1024
export const MAX_BLOCKS = 64
export const MAX_OPTION_LABEL = 512

export const CompactInstructions = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .refine(
      (text) => !measureUtf8ByteLength(text, { stopAfterBytes: MAX_PROMPT_BYTES }).exceededLimit
    )
)

export const SendImageRefBlock = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('image-ref'),
      path: z.string().min(1).max(4096).optional(),
      url: z.string().min(1).max(4096).optional(),
      alt: z.string().max(MAX_OPTION_LABEL).optional()
    })
    .strict()
    .refine(
      (value) => Boolean(value.path) !== Boolean(value.url),
      'Provide exactly one of path/url'
    )
)

/** Clients may author only user turns; provider-owned assistant/tool content must never be forged into another client’s timeline. */
export const SendBlock = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string() }).strict(),
    SendImageRefBlock
  ])
)

export const MAX_SKILL_REFS = 16

/** A skill the user picked from the menu, by the file its agent selects it by. */
export const SendSkillRef = lazyZodSchema(() =>
  z
    .object({ name: z.string().min(1).max(MAX_OPTION_LABEL), path: z.string().min(1).max(4096) })
    .strict()
)

export const SendBodyStructure = lazyZodSchema(() =>
  z
    .object({
      kind: z.literal('message'),
      role: z.literal('user'),
      blocks: z.array(SendBlock).min(1).max(MAX_BLOCKS),
      skills: z.array(SendSkillRef).min(1).max(MAX_SKILL_REFS).optional()
    })
    .strict()
)

/** Match SendBody’s host UTF-8 byte count where Buffer is unavailable, so clients refuse oversized sends before submission. */
export function structuredAgentSessionBlocksByteLength(blocks: readonly unknown[]): number {
  return measureUtf8ByteLength(JSON.stringify(blocks)).byteLength
}

export function structuredAgentSessionBlocksTooLarge(blocks: readonly unknown[]): boolean {
  return measureUtf8ByteLength(JSON.stringify(blocks), { stopAfterBytes: MAX_PROMPT_BYTES })
    .exceededLimit
}

// Buffer-free: phones parse sends too.
export const SendBody = lazyZodSchema(() =>
  SendBodyStructure.refine(
    (value) => !structuredAgentSessionBlocksTooLarge(value.blocks),
    'Message is too large'
  )
)

export const SendParams = lazyZodSchema(() =>
  z
    .strictObject({
      envelope: MutationEnvelope,
      retryUnknown: z.literal(true).optional(),
      /** Host-held draft while active; gate strict payloads on agent-session.queued-messages.v2.
       * Operation fingerprint only, never body fingerprint. */
      delivery: z.literal('queue-if-active').optional(),
      /** Requires agent-session.steer-draft.v1; the host captures running-turn choices. */
      steer: z.literal(true).optional(),
      /** Preserve composer options until dispatch; requires agent-session.send-options.v1. Operation fingerprint only. */
      options: AgentSessionOptions.optional(),
      selection: AgentSessionSelectionSchema.optional(),
      optionsAgent: z.string().refine(isStructuredAgentId, 'Invalid agent').optional(),
      targetSelection: z
        .strictObject({
          agent: z.string().refine(isStructuredAgentId, 'Invalid agent'),
          options: AgentSessionOptions.optional(),
          permissionMode: z.enum(['own', 'ask', 'accept-edits', 'auto', 'full-access']).optional()
        })
        .optional(),
      // Strict payload: only hosts advertising the bound usage-limit send capability accept this.
      usageLimitContinuationOfTurnItemId: Identifier('Invalid source turn item id').optional(),
      usageLimitContinuation: z
        .strictObject({
          turnItemId: Identifier('Invalid source turn item id'),
          resetsAt: z.number().finite(),
          resetFromSwitch: z.literal(true)
        })
        .optional(),
      body: SendBody
    })
    .refine(
      (value) => value.options === undefined || value.selection === undefined,
      'Choose options or selection'
    )
    .refine((send) => !(send.steer && send.delivery), 'Steering cannot request queued delivery')
)

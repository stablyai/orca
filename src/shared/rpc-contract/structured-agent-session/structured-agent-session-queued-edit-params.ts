import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { Identifier, SessionId } from './structured-agent-session-identifiers'
import { MutationEnvelope } from './structured-agent-session-mutation-envelope'
import {
  MAX_BLOCKS,
  MAX_PROMPT_BYTES,
  SendImageRefBlock,
  SendSkillRef,
  MAX_SKILL_REFS
} from './structured-agent-session-message-params'
import {
  MAX_NATIVE_CHAT_CITATIONS,
  NativeChatCitationSchema
} from '../../native-chat/input/quotes/native-chat-citation'

const moveIdentity = {
  envelope: MutationEnvelope,
  messageId: Identifier('Invalid queued message id')
}
export const QueuedMessageMoveParams = lazyZodSchema(() =>
  z.union([
    z
      .object({ ...moveIdentity, beforeMessageId: Identifier('Invalid anchor id').nullable() })
      .strict(),
    z.object({ ...moveIdentity, afterMessageId: Identifier('Invalid anchor id') }).strict()
  ])
)

export const QueuedMessageUpdateParams = lazyZodSchema(() =>
  z
    .object({
      envelope: MutationEnvelope,
      messageId: Identifier('Invalid queued message id'),
      expectedBodyFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      text: z.string().refine((text) => new TextEncoder().encode(text).length <= MAX_PROMPT_BYTES),
      /** Complete ordered images with agent-session.queued-message-image-edit.v1; absent preserves images for old clients.
       * Shared edit bounds count images with the text block. */
      images: z.array(SendImageRefBlock).max(MAX_BLOCKS).optional(),
      skills: z.array(SendSkillRef).max(MAX_SKILL_REFS).optional(),
      /** Quote sources added while editing; the card's own citations are kept without them. */
      citations: z.array(NativeChatCitationSchema).max(MAX_NATIVE_CHAT_CITATIONS).optional()
    })
    .strict()
)

const QueuedMessageEditIdentity = lazyZodSchema(() =>
  z.object({
    sessionId: SessionId,
    messageId: Identifier('Invalid queued message id'),
    editId: Identifier('Invalid edit id')
  })
)

export const QueuedMessageEditHoldParams = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    QueuedMessageEditIdentity.extend({
      action: z.literal('acquire'),
      expectedBodyFingerprint: z.string().regex(/^[0-9a-f]{64}$/)
    }).strict(),
    QueuedMessageEditIdentity.extend({ action: z.literal('renew') }).strict(),
    QueuedMessageEditIdentity.extend({ action: z.literal('release') }).strict()
  ])
)

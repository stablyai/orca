import * as z from 'zod'
import { BOT_AGENTS } from '../bot-types'
import { AGENT_TURN_OUTCOMES } from '../agent-status/lifecycle/agent-turn-outcome'
import { BotAvatarColorSchema } from './bot-avatar-color'
import { BotStoredOutfitSchema } from './bot-avatar-outfit'
import { isAdmissibleAgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock, NativeChatMessage } from '../native-chat/native-chat-types'
import { isBotProseBlock, isQuietBotResult, quietBotResultText } from '../bot-quiet-result'
import { AutomationRunMessageSchema } from '../automations/automation-run-message'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BotGroupRemoteMemberSchema, StoredBotFailureSchema } from './bot-group-record-schema'

export {
  cutBotGroupThreadTitle,
  BotGroupLatestSchema,
  BotGroupPeerScopeSchema,
  BotGroupRemoteBotsSchema,
  BotGroupRemoteMemberSchema,
  BotGroupReplyMode,
  BotGroupReplyPreviewSchema,
  BotGroupSchema,
  BotGroupThreadName,
  LegacyBotGroupSchema,
  type BotGroup,
  type BotGroupLatest,
  type BotGroupMember,
  type BotGroupPeerScope,
  type BotGroupRemoteMember,
  type BotGroupReplyPreview,
  type BotGroupThread,
  type LegacyBotGroup
} from './bot-group-record-schema'

/** One native operation a post started; the bot's name, avatar and agent as they were then. */
export const BotGroupTurnSchema = lazyZodSchema(() =>
  z.object({
    operationId: z.string(),
    botId: z.string(),
    botName: z.string(),
    avatar: z.string().nullable(),
    avatarColor: BotAvatarColorSchema.nullable().optional().catch(undefined),
    avatarOutfit: BotStoredOutfitSchema.nullable().optional().catch(undefined),
    agent: z.enum(BOT_AGENTS),
    sessionId: z.string(),
    mailbox: z.literal(true).optional(),
    /** Read from the worker relation, never stored on the message. */
    workerDispatchIds: z.array(z.string()).optional(),
    error: z.string().optional(),
    /** `error`'s code, so each client can say it in its reader's language. */
    failure: StoredBotFailureSchema,
    revoked: z.literal(true).optional(),
    /** The finished reply, saved when the turn ended; null when it ended without one. Absent while
     *  the turn runs, and on turns saved before replies were. */
    reply: z.string().nullable().optional(),
    /** When the finished reply completed, saved alongside `reply`. */
    replyAt: z.number().optional(),
    /** The journal item id of the assistant message starting `reply`. */
    replyMessageId: z.string().optional(),
    /** How the turn ended, saved beside `reply`. */
    outcome: z.enum(AGENT_TURN_OUTCOMES).optional().catch(undefined),
    /** How long the turn worked, in milliseconds, saved beside `reply`. */
    durationMs: z.number().finite().nonnegative().optional().catch(undefined),
    /** Its answer to another member's request: sent as mail, so its own chat shows only the call. */
    answer: z.string().optional(),
    /** When the peer answer mail was recorded. */
    answerAt: z.number().optional(),
    /** The members its reply named, saved as their hand-offs were reserved: a replay wakes none. */
    handedOff: z.array(z.string()).optional(),
    /** The members it sent peer requests to: its @mentions of them wake no second turn. */
    mailed: z.array(z.string()).optional(),
    frozenItems: z
      .array(z.custom<AgentJournalRenderItem>(isAdmissibleAgentJournalRenderItem))
      .optional()
  })
)

export const BotGroupPostedReplySchema = lazyZodSchema(() =>
  z.object({
    order: z.object({
      after: z.number().int().nonnegative(),
      reply: z.number().int().positive(),
      tie: z.number().int().nonnegative().optional()
    }),
    turn: BotGroupTurnSchema
  })
)

/** A post's question to one remote member, by the mail id it went with. `sending` that is not in
 *  flight never left this computer. An answer replaces a notice, never the reverse. */
export const BotGroupRemoteAskSchema = lazyZodSchema(() =>
  BotGroupRemoteMemberSchema.extend({
    requestId: z.string().min(1),
    /** `failed`: refused before that computer took it. `unknown`: it may have; an answer still lands. */
    state: z.enum(['sending', 'sent', 'failed', 'unknown']),
    error: z.string().optional(),
    /** `error`'s code, so each client can say it in its reader's language. */
    failure: StoredBotFailureSchema,
    /** The room was stopped while this ask was unanswered; that computer may still answer. */
    stopped: z.literal(true).optional(),
    reply: z
      .discriminatedUnion('kind', [
        z.object({
          kind: z.literal('answer'),
          text: z.string(),
          /** Shortened here; the whole answer is in this computer's mail. */
          truncated: z.literal(true).optional(),
          messageId: z.string().optional(),
          receivedAt: z.number().nullable().optional(),
          receivedSequence: z.number().optional()
        }),
        /** That computer told this one the bot won't answer. */
        z.object({ kind: z.literal('notice') })
      ])
      .optional()
  })
)

/** An image attached to a group post, committed in the host's chat-attachment store. */
export const BotGroupMessageImageSchema = lazyZodSchema(() =>
  z.object({
    path: z.string().min(1),
    name: z.string().min(1),
    bytes: z.number().int().nonnegative()
  })
)

export const BotGroupMessageSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    groupId: z.string().min(1),
    /** The thread it was posted in; absent in the original room. */
    threadId: z.string().min(1).optional(),
    sequence: z.number().int().nonnegative(),
    author: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('owner') }),
      z.object({ kind: z.literal('bot'), id: z.string(), name: z.string() })
    ]),
    text: z.string(),
    images: z.array(BotGroupMessageImageSchema).optional(),
    createdAt: z.number(),
    rootRequestId: z.string().optional(),
    rootSequence: z.number().optional(),
    /** The member whose explicit peer request this mail turn answers; `told` when it was only status. */
    requester: z
      .object({ id: z.string(), name: z.string(), told: z.literal(true).optional() })
      .optional(),
    /** The member whose reply this follow-up turn reads, on the asker's own mail turn. */
    answeredBy: z.object({ id: z.string(), name: z.string() }).optional(),
    /** Legacy, read only: the hand-off count older builds saved on a person's post. */
    handoffs: z.number().int().nonnegative().optional(),
    /** Woken by an `@Name` in the requester's reply. */
    mentioned: z.literal(true).optional(),
    /** Legacy: the paused line older builds saved after a hand-off cap; it starts no turn. */
    pausedAfter: z.number().int().positive().optional(),
    /** A member's line for a change to its items made outside the room, such as the owner's answer: a
     *  request of its own, like a person's post, that hand-offs, peer mail and Stop attach to. */
    fromItems: z.literal(true).optional(),
    /** A member's line for a worker report that landed after the request it served was stopped: a
     *  request of its own, as `fromItems` is. */
    fromReports: z.literal(true).optional(),
    /** This mail wake can post its finished reply separately from the wake line. */
    mailFollowUp: z.literal(true).optional(),
    /** On a post an automation's run made, served as its owner's: the run, shown as its run row. */
    automationRun: AutomationRunMessageSchema.optional().catch(undefined),
    /** Beside `automationRun`: where the run's words came from and who did its event, so a hand-off
     *  or a replay of the post keeps them out of the owner's own words. */
    memorySource: z.string().min(1).optional().catch(undefined),
    triggeredBy: z
      .object({
        source: z.string(),
        event: z.string().optional(),
        actor: z.string().optional(),
        actorId: z.string().optional(),
        place: z.string().optional()
      })
      .optional()
      .catch(undefined),
    turns: z.array(BotGroupTurnSchema),
    /** The post's questions to remote members; older or unreadable ones are dropped, never the post. */
    remoteAsks: z.array(BotGroupRemoteAskSchema).optional().catch(undefined)
  })
)

export type BotGroupRemoteAsk = z.infer<typeof BotGroupRemoteAskSchema>
export type BotGroupTurn = z.infer<typeof BotGroupTurnSchema>
export type BotGroupReplyOrder = BotGroupPostedReply['order']
export type BotGroupPostedReply = z.infer<typeof BotGroupPostedReplySchema>
export type BotGroupMessageImage = z.infer<typeof BotGroupMessageImageSchema>
export type BotGroupMessage = z.infer<typeof BotGroupMessageSchema>

/** Whether a line starts a request of its own: a person's post, an item change made outside the
 *  room, or a worker report that landed after a Stop. */
export function startsBotGroupRequest(
  message: Pick<BotGroupMessage, 'author' | 'fromItems' | 'fromReports'>
): boolean {
  return (
    message.author.kind === 'owner' || message.fromItems === true || message.fromReports === true
  )
}

const WORD_CHARACTER = /[\p{L}\p{N}]/u

function answerMatchIndex(words: string, answer: string): number {
  const said = answer.trim()
  if (!said) {
    return -1
  }
  for (let at = words.indexOf(said); at !== -1; at = words.indexOf(said, at + 1)) {
    const before = words[at - 1] ?? ''
    const after = words[at + said.length] ?? ''
    if (!WORD_CHARACTER.test(before) && !WORD_CHARACTER.test(after)) {
      return at
    }
  }
  return -1
}

/** Whether a turn's own words already say its answer to a member's request, as whole words: an
 *  answer of `42` is not said by `142 files`. */
function holdsAnswer(words: string, answer: string): boolean {
  return answerMatchIndex(words, answer) !== -1
}

/** A turn's reply as room history: its answer to a member's request added unless the reply
 *  already says it, and a quiet reply's marker dropped. Null when neither has words. */
export function botGroupTurnReplyText(
  reply: string | null | undefined,
  answer: string | undefined
): string | null {
  const said = reply && isQuietBotResult(reply) ? quietBotResultText(reply) : (reply ?? '')
  if (!answer?.trim() || holdsAnswer(said, answer)) {
    return said || null
  }
  return said ? `${said}\n\n${answer}` : answer
}

function assistantMessageText(message: NativeChatMessage): string {
  return message.role === 'assistant'
    ? message.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
    : ''
}

/** Finds the assistant message id that satisfied peer-answer deduplication when
 *  `withBotGroupTurnAnswer` suppressed the synthetic `${operationId}:answer` row. */
export function botGroupTurnAnswerMessageId(
  messages: readonly NativeChatMessage[],
  turn: Pick<BotGroupTurn, 'operationId' | 'answer'>
): string | undefined {
  const answer = turn.answer?.trim()
  if (!answer || messages.some((message) => message.id === `${turn.operationId}:answer`)) {
    return undefined
  }
  const entries: { id: string; text: string }[] = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const text = assistantMessageText(message)
    if (!text) {
      continue
    }
    if (holdsAnswer(text, answer)) {
      return message.id
    }
    entries.unshift({ id: message.id, text })
  }
  if (entries.length === 0) {
    return undefined
  }
  const joined = entries.map((entry) => entry.text).join('\n')
  const matchStart = answerMatchIndex(joined, answer)
  if (matchStart === -1) {
    return undefined
  }
  const matchEnd = matchStart + answer.length
  let offset = 0
  let matchedId: string | undefined
  for (const entry of entries) {
    const entryStart = offset
    const entryEnd = entryStart + entry.text.length
    if (entryEnd > matchStart && entryStart < matchEnd) {
      matchedId = entry.id
    }
    offset = entryEnd + 1
  }
  return matchedId
}

/** A turn's rows as the room draws them: closed by its saved reply when the journal holds no prose,
 *  and by its answer to a member's request, unless the shown words already say it. `journalMessages`
 *  is the unfolded transcript, so prose that was folded away is not drawn again. */
export function withBotGroupTurnAnswer(
  messages: NativeChatMessage[],
  turn: Pick<BotGroupTurn, 'operationId' | 'answer' | 'reply'>,
  journalMessages: readonly NativeChatMessage[] = messages
): NativeChatMessage[] {
  const words = messages.map(assistantMessageText).filter(Boolean).join('\n')
  const reply =
    turn.reply &&
    !journalMessages.some(
      (message) => message.role === 'assistant' && message.blocks.some(isBotProseBlock)
    )
      ? turn.reply
      : undefined
  const text = botGroupTurnReplyText(reply, turn.answer)
  return text?.trim() && !holdsAnswer(words, text)
    ? [
        ...messages,
        {
          id: `${turn.operationId}:answer`,
          role: 'assistant',
          blocks: [{ type: 'text', text }],
          timestamp: null,
          source: 'transcript'
        }
      ]
    : messages
}

/** An owner post's transcript blocks for desktop and mobile message rows. */
export function botGroupOwnerMessageBlocks(
  message: Pick<BotGroupMessage, 'text' | 'images'>
): NativeChatBlock[] {
  return [
    ...(message.text ? [{ type: 'text' as const, text: message.text }] : []),
    ...(message.images?.map(({ path, name }) => ({
      type: 'image-ref' as const,
      path,
      alt: name
    })) ?? [])
  ]
}

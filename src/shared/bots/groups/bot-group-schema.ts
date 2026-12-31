import * as z from 'zod'
import { BotAgentSchema } from '../../bot-types'
import { AGENT_TURN_OUTCOMES } from '../../agent-status/lifecycle/agent-turn-outcome'
import { BotAvatarColorSchema } from '../avatars/bot-avatar-color'
import { BotStoredOutfitSchema } from '../avatars/bot-avatar-outfit'
import { AgentJournalMessageCommandSchema } from '../../agent-session/conversation-context/agent-session-compaction'
import { isAdmissibleAgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock, NativeChatMessage } from '../../native-chat/native-chat-types'
import { isBotProseBlock, isQuietBotResult, quietBotResultText } from '../../bot-quiet-result'
import { AutomationRunMessageSchema } from '../../automations/automation-run-message'
import {
  extendTaskTeardown,
  type TaskTeardownSuffix
} from '../../agent-session/requests/turn-reply-task-teardown'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BotGroupRemoteMemberSchema, StoredBotFailureSchema } from './bot-group-record-schema'

export {
  cutBotGroupThreadTitle,
  BotGroupLatestSchema,
  BotGroupPeerScopeSchema,
  BotGroupRemoteBotsSchema,
  BotGroupReplyMode,
  BotGroupSchema,
  BotGroupThreadName,
  LegacyBotGroupSchema,
  type BotGroup,
  type BotGroupLatest,
  type BotGroupMember,
  type BotGroupPeerScope,
  type BotGroupRemoteMember,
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
    agent: BotAgentSchema,
    sessionId: z.string(),
    mailbox: z.literal(true).optional(),
    /** Its end is saved where the room then stands; absent on turns older builds started. */
    placed: z.literal(true).optional().catch(undefined),
    /** Read from the worker relation, never stored on the message. */
    workerDispatchIds: z.array(z.string()).optional(),
    error: z.string().optional(),
    /** `error`'s code, so each client can say it in its reader's language. */
    failure: StoredBotFailureSchema,
    revoked: z.literal(true).optional(),
    /** The finished reply, saved when the turn ended; null when it ended without one. Absent while
     *  the turn runs, and on turns saved before replies were. */
    reply: z.string().nullable().optional(),
    /** How the turn ended, saved beside `reply`. */
    outcome: z.enum(AGENT_TURN_OUTCOMES).optional().catch(undefined),
    /** How long the turn worked, in milliseconds, saved beside `reply`. */
    durationMs: z.number().finite().nonnegative().optional().catch(undefined),
    /** When the turn ended, on the clock `order.reply` uses, saved beside `reply`. */
    endedAt: z.number().finite().optional().catch(undefined),
    /** The later person post that joined this turn and took its reply from there on. */
    continuedBy: z.string().optional().catch(undefined),
    /** Steered into a turn an earlier post opened and keeps: that post holds the reply, so this
     *  one shows no turn of its own once the turn stops working. */
    openerKeepsTurn: z.literal(true).optional().catch(undefined),
    /** Its answer to another member's request: sent as mail, so its own chat shows only the call. */
    answer: z.string().optional(),
    /** The members its reply named, saved as their hand-offs were reserved: a replay wakes none. */
    handedOff: z.array(z.string()).optional(),
    /** The members it sent peer requests to: its @mentions of them wake no second turn. */
    mailed: z.array(z.string()).optional(),
    /** The same for each turn the member opened on its own after this one, by its operation: such a
     *  turn has no line to keep it on until its reply is posted. */
    wokenMailed: z.record(z.string(), z.array(z.string())).optional().catch(undefined),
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
          truncated: z.literal(true).optional()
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
    /** Keep the sender's choice across remote delivery and pending-send recovery. */
    followUps: z.enum(['steer', 'queue']).optional().catch(undefined),
    images: z.array(BotGroupMessageImageSchema).optional(),
    /** The post is this command, which each turn runs instead of reading the room. */
    command: AgentJournalMessageCommandSchema.optional().catch(undefined),
    createdAt: z.number(),
    rootRequestId: z.string().optional(),
    rootSequence: z.number().optional(),
    /** On a bot's own post: the request it was serving, which a Stop ends with whoever it woke. */
    requestSequence: z.number().optional(),
    /** Beside `requestSequence`: the member sessions the request came through; a Stop of any ends it. */
    requestSessions: z.array(z.string()).optional(),
    /** On a line that stands where it was posted: the request it continues, and the words it answers
     *  when the room shows them: that post's, or `from`'s answer. A room page carries this in place of
     *  the two root fields, which older lines are grouped by. */
    serves: z
      .object({
        id: z.string(),
        text: z.string().optional(),
        from: z.object({ id: z.string(), name: z.string(), operationId: z.string() }).optional()
      })
      .optional()
      .catch(undefined),
    /** A person's post was answered here, below newer lines; its turn still takes over as theirs. */
    answersPerson: z.literal(true).optional().catch(undefined),
    /** The turns that asked for, handed off or started what this line reads: it follows their replies. */
    parentOperationIds: z.array(z.string()).optional().catch(undefined),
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
    /** A bot's own post, sent with `orca bot room post`: a request of its own, in that bot's words. */
    posted: z.literal(true).optional(),
    /** A member's line for its own bot's request from another of its chats (its Home Chat, a run):
     *  a request of its own, as `fromItems` is, authored by the bot, never the owner. */
    fromChat: z.literal(true).optional(),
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
export type BotGroupPostedReply = z.infer<typeof BotGroupPostedReplySchema>
export type BotGroupMessageImage = z.infer<typeof BotGroupMessageImageSchema>
export type BotGroupMessage = z.infer<typeof BotGroupMessageSchema>

/** Whether a line starts a request of its own: a person's post, an item change made outside the
 *  room, a worker report that landed after a Stop, a member's request from its other chats, or a bot's
 *  own post. */
export function startsBotGroupRequest(
  message: Pick<BotGroupMessage, 'author' | 'fromItems' | 'fromReports' | 'fromChat' | 'posted'>
): boolean {
  return (
    message.author.kind === 'owner' ||
    message.fromItems === true ||
    message.fromReports === true ||
    message.fromChat === true ||
    message.posted === true
  )
}

/** The request a line belongs to, as Stop counts them: one stopped through it runs no more turns. */
export function botGroupRequestSequence(
  message: Pick<BotGroupMessage, 'sequence' | 'rootSequence' | 'requestSequence'>
): number {
  return message.rootSequence ?? message.requestSequence ?? message.sequence
}

const WORD_CHARACTER = /[\p{L}\p{N}]/u

/** Whether a turn's own words already say its answer to a member's request, as whole words: an
 *  answer of `42` is not said by `142 files`. */
function holdsAnswer(words: string, answer: string): boolean {
  const said = answer.trim()
  for (let at = words.indexOf(said); at !== -1; at = words.indexOf(said, at + 1)) {
    const before = words[at - 1] ?? ''
    const after = words[at + said.length] ?? ''
    if (!WORD_CHARACTER.test(before) && !WORD_CHARACTER.test(after)) {
      return true
    }
  }
  return false
}

/** The room quotes both parts together but renders their Markdown independently. */
function botGroupTurnReplyParts(
  reply: string | null | undefined,
  answer: string | undefined
): string[] {
  const said = reply && isQuietBotResult(reply) ? quietBotResultText(reply) : (reply ?? '')
  if (!answer?.trim() || holdsAnswer(said, answer)) {
    return said ? [said] : []
  }
  return said ? [said, answer] : [answer]
}

/** A turn's reply as room history, including any distinct answer to a member's request. */
export function botGroupTurnReplyText(
  reply: string | null | undefined,
  answer: string | undefined
): string | null {
  return botGroupTurnReplyParts(reply, answer).join('\n\n') || null
}

/** A turn's rows as the room draws them: closed by its saved reply when the journal holds no prose,
 *  and by its answer to a member's request, unless the shown words already say it. `journalMessages`
 *  is the unfolded transcript, so prose that was folded away is not drawn again. */
export function withBotGroupTurnAnswer(
  messages: NativeChatMessage[],
  turn: Pick<BotGroupTurn, 'operationId' | 'answer' | 'reply'>,
  journalMessages: readonly NativeChatMessage[] = messages
): NativeChatMessage[] {
  const reply =
    turn.reply &&
    !journalMessages.some(
      (message) => message.role === 'assistant' && message.blocks.some(isBotProseBlock)
    )
      ? turn.reply
      : undefined
  const parts = botGroupTurnReplyParts(reply, turn.answer)
  if (parts.length === 0) {
    return messages
  }
  const prose: string[] = []
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.blocks) {
        if (block.type === 'text') {
          prose.push(block.text)
        }
      }
    }
  }
  const words = prose.join('\n')
  const added = parts
    .filter((text) => text.trim() && !holdsAnswer(words, text))
    .map((text, index, rows): NativeChatMessage => ({
      id: `${turn.operationId}:${index === rows.length - 1 ? 'answer' : 'reply'}`,
      role: 'assistant',
      blocks: [{ type: 'text', text }],
      timestamp: null,
      source: 'transcript'
    }))
  return added.length ? [...messages, ...added] : messages
}

/** An owner post's transcript blocks for desktop and mobile message rows. */
export function botGroupOwnerMessageBlocks(
  message: Pick<BotGroupMessage, 'text'> & { images?: readonly { path: string; name: string }[] }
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

/** A finished turn's rows with its whole answer replaced by an edit: every message of it back to its
 *  last tool call, as `structuredAgentSessionTurnReply` joins them. Its work rows stay. */
export function withBotGroupTurnEdit(
  messages: NativeChatMessage[],
  operationId: string,
  text: string | undefined
): NativeChatMessage[] {
  if (text === undefined) {
    return messages
  }
  const at = messages.findLastIndex(
    (message) => message.role === 'assistant' && message.blocks.some(isBotProseBlock)
  )
  const closing = messages[at]
  let from = at
  let journalAnswer = false
  let teardown: TaskTeardownSuffix | undefined
  for (let index = at; index >= 0; index -= 1) {
    const { id, role, blocks } = messages[index]!
    const calls = index < at ? blocks.filter((block) => block.type === 'tool-call') : []
    // Stopping background tasks after the answer does not make that answer commentary.
    const transparent = calls.toReversed().every((call) => {
      teardown = journalAnswer ? undefined : extendTaskTeardown(teardown, call)
      return teardown !== undefined
    })
    if (!transparent) {
      break
    }
    if (role === 'assistant' && blocks.some(isBotProseBlock)) {
      if (teardown?.kind === 'lookup') {
        break
      }
      from = index
      // Rows `withBotGroupTurnAnswer` added stand after the journal's own answer.
      journalAnswer ||= !id.startsWith(`${operationId}:`)
    }
  }
  const kept = messages.slice(Math.max(from, 0), at + 1).flatMap((message) => {
    if (message.role !== 'assistant' || !message.blocks.some(isBotProseBlock)) {
      return [message]
    }
    const blocks = message.blocks.filter((block) => !isBotProseBlock(block))
    return blocks.length > 0 ? [{ ...message, blocks }] : []
  })
  const edited: NativeChatMessage = {
    ...(closing ?? { role: 'assistant', timestamp: null, source: 'transcript' }),
    id: `${operationId}:edit`,
    blocks: [{ type: 'text', text }]
  }
  return closing
    ? [...messages.slice(0, from), ...kept, edited, ...messages.slice(at + 1)]
    : [...messages, edited]
}

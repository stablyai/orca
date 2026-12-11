import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../agent-session/requests/structured-agent-session-turn-reply'
import { sliceTailAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import { remoteMemberKey } from './bot-group-mentions'
import { remoteAnswerLines, remoteMemberAsked } from './bot-group-remote-context'
import type { BotGroup, BotGroupMember, BotGroupMessage } from './bot-group-schema'

export {
  botGroupLatestOperation,
  botGroupOrcaContinue,
  botGroupOperationAdmitted,
  botGroupSendOperation,
  botGroupTurnItems,
  botGroupTurnOperation,
  createBotGroupJournalIndexer,
  indexBotGroupJournal,
  type BotGroupJournalLookup
} from './bot-group-journal'

export {
  BotGroupCreate,
  BotGroupRead,
  BotGroupTurnRows,
  BotGroupUpdate,
  BotGroupReorder,
  BotGroupSend,
  BotGroupReparent,
  BotGroupCorrect,
  BotGroupStop,
  BotGroupNewThread,
  BotGroupRenameThread,
  BotGroupDelete
} from './bot-group-command-schemas'

export {
  botGroupSavedTurnNoReplyKind,
  botGroupSavedTurnStatus,
  botGroupTurnEndFields,
  botGroupTurnHasSavedEnd,
  type BotGroupSavedTurnNoReplyKind,
  type BotGroupSavedTurnStatus
} from './bot-group-turn-end'

export {
  BotGroupReplyMode,
  botGroupOwnerMessageBlocks,
  botGroupTurnReplyText,
  withBotGroupTurnAnswer
} from './bot-group-schema'
export type {
  BotGroup,
  BotGroupLatest,
  BotGroupMember,
  BotGroupMessage,
  BotGroupMessageImage,
  BotGroupRemoteAsk,
  BotGroupRemoteMember,
  BotGroupThread,
  BotGroupTurn
} from './bot-group-schema'

export type { BotGroupDisplayPlacement } from './bot-group-display-placement'
export type { BotGroupAutoRoutingConfig } from './bot-group-record-schema'
export {
  buildBotGroupThreadForest,
  botGroupThreadNodePreview,
  botGroupThreadTextPreview,
  DEFAULT_BOT_GROUP_MAX_VISUAL_DEPTH,
  findBotGroupThreadAncestorIds,
  findBotGroupThreadAncestorPath,
  type BotGroupThreadMessageNode,
  type BotGroupThreadMissingParentNode,
  type BotGroupThreadNode,
  type BotGroupThreadRoot,
  type BotGroupThreadTurnNode
} from './bot-group-thread-tree'

/** The group and thread behind a room tab, whose entity is the group's id or a thread's. */
export function findBotGroupRoom(
  groups: readonly BotGroup[],
  roomId: string
): { group: BotGroup; threadId: string | undefined } | null {
  for (const group of groups) {
    if (group.id === roomId) {
      return { group, threadId: undefined }
    }
    if (group.threads?.some((thread) => thread.id === roomId)) {
      return { group, threadId: roomId }
    }
  }
  return null
}

/** The group as one room sees it: that room's member sessions in `members`. */
export function botGroupRoom(group: BotGroup, threadId: string | undefined): BotGroup {
  if (!threadId) {
    return group
  }
  const thread = group.threads?.find((thread) => thread.id === threadId)
  if (!thread) {
    throw new Error('This thread is no longer in the group.')
  }
  return { ...group, members: thread.members }
}

/** The room a current or former member session belongs to: the original room's (no threadId) or
 *  a thread's. For history only; access follows current members. */
export function findBotGroupRoomOfSession(
  groups: readonly BotGroup[],
  sessionId: string
): { group: BotGroup; threadId: string | undefined } | null {
  const holds = (room: Pick<BotGroup, 'members' | 'formerSessionIds'>) =>
    room.members.some((member) => member.sessionId === sessionId) ||
    room.formerSessionIds?.includes(sessionId) === true
  for (const group of groups) {
    if (holds(group)) {
      return { group, threadId: undefined }
    }
    const thread = group.threads?.find(holds)
    if (thread) {
      return { group, threadId: thread.id }
    }
  }
  return null
}

/** Every session that is or was a member of these rooms: the chats a group's items come from. */
export function botGroupSessionIds(
  rooms: readonly Pick<BotGroup, 'members' | 'formerSessionIds'>[]
): string[] {
  return rooms.flatMap((room) => [
    ...room.members.map((member) => member.sessionId),
    ...(room.formerSessionIds ?? [])
  ])
}

/** Every room's members: the original room's, then each thread's. */
export function botGroupRoomMembers(
  group: Pick<BotGroup, 'members' | 'threads'>
): BotGroupMember[][] {
  return [group.members, ...(group.threads ?? []).map((thread) => thread.members)]
}

/** A group member's own native session, as opposed to Home or any other chat. */
export function isBotGroupMemberSession(sessionId: string | null | undefined): sessionId is string {
  return sessionId?.startsWith('bot-group-member-') === true
}

/** A remote member's id in mentions and reply audiences: bot ids are unique only per computer. */
export const botGroupRemoteKey = remoteMemberKey

export function botGroupCompletedText(items: readonly AgentJournalRenderItem[]): string | null {
  return botGroupCompletedReply(items)?.text ?? null
}

/** A turn's finished reply (`text` cut for room history, `full` whole) and when it finished; null
 *  until it completes with text. */
export function botGroupCompletedReply(
  items: readonly AgentJournalRenderItem[]
): { text: string; full: string; completedAt: number | undefined } | null {
  const turn = items.find((item) => item.body.kind === 'turn')
  if (turn?.body.kind !== 'turn' || turn.body.state !== 'completed') {
    return null
  }
  if (turn.body.outcome !== undefined && readAgentJournalTurnOutcome(turn.body) !== 'success') {
    return null
  }
  const completedAt = turn.body.completedAt
  const { botProse: full } = structuredAgentSessionTurnReply(items, turn.itemId)
  return full ? { text: sliceTailAtCodeUnitLimit(full, 16_000), full, completedAt } : null
}

/** What a member has not seen: posts and replies since it was last asked (all, if new), newest kept
 *  under the cap. Local replies are keyed by operation; remote answers ride on their post. */
export function botGroupContext(
  messages: readonly BotGroupMessage[],
  completed: ReadonlyMap<string, string>,
  member: Pick<BotGroupMember, 'botId' | 'sessionId'> | { remoteKey: string }
): string {
  const local = 'sessionId' in member ? member : null
  const remoteKey = 'remoteKey' in member ? member.remoteKey : null
  const seen = messages.findLastIndex((message) =>
    local
      ? message.turns.some(
          (turn) => turn.sessionId === local.sessionId && !turn.mailbox && !turn.error
        )
      : remoteMemberAsked(message, remoteKey)
  )
  const reported = new Map(messages.map(({ reportOperationId, text }) => [reportOperationId, text]))
  const lines = messages.slice(Math.max(seen, 0)).flatMap((message, index) => [
    ...(seen !== -1 && index === 0
      ? []
      : [
          {
            author: message.author,
            text: message.text,
            ...(message.images?.length
              ? { images: message.images.map(({ name, path }) => ({ name, path })) }
              : {})
          }
        ]),
    ...message.turns.flatMap((turn) => {
      if (message.reportOperationId === turn.operationId) {
        return []
      }
      const report = reported.get(turn.operationId)
      const text =
        report === undefined
          ? completed.get(turn.operationId)
          : turn.answer && !report.includes(turn.answer)
            ? turn.answer
            : undefined
      return text && turn.botId !== local?.botId
        ? [{ author: { kind: 'bot' as const, id: turn.botId, name: turn.botName }, text }]
        : []
    }),
    ...remoteAnswerLines(message, remoteKey)
  ])
  return fitBotGroupContext(lines)
}

/** The serialized room history a member turn quotes, at most. */
export const BOT_GROUP_CONTEXT_MAX = 24_000

/** Room history lines serialized under the context budget: the oldest go first, never the last
 *  `kept` (lines a turn must see, such as the reply that handed it the turn). */
export function fitBotGroupContext(lines: readonly unknown[], kept = 0): string {
  let start = 0
  while (
    start < lines.length - kept &&
    JSON.stringify(lines.slice(start)).length > BOT_GROUP_CONTEXT_MAX
  ) {
    start += 1
  }
  return JSON.stringify(lines.slice(start))
}

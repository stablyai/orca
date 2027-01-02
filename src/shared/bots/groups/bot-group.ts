import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../../agent-session/requests/structured-agent-session-turn-reply'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../text/surrogate-safe-text-slice'
import { remoteMemberKey } from './bot-group-mentions'
import { remoteAnswerLines, remoteMemberAsked } from './bot-group-remote-context'
import type { BotGroup, BotGroupMember, BotGroupMessage } from './bot-group-schema'
import { isBotGroupMemberSession } from './bot-group-member-session'

export { isBotGroupMemberSession } from './bot-group-member-session'
export {
  botGroupOperationAdmitted,
  botGroupSendOperation,
  botGroupTurnItems,
  createBotGroupJournalIndexer,
  type BotGroupSessionTurnReader,
  indexBotGroupJournal,
  type BotGroupJournalLookup
} from './bot-group-journal'
export {
  botGroupLatestOperation,
  botGroupOrcaContinue,
  botGroupTurnOperation
} from './bot-group-turn-operations'

export {
  BotGroupCreate,
  BotGroupRead,
  BotGroupTurnRows,
  BotGroupUpdate,
  BotGroupReorder,
  BotGroupSend,
  BotGroupStop,
  BotGroupNewThread,
  BotGroupRenameThread,
  BotGroupDelete
} from './bot-group-command-schemas'

export {
  readBotGroupDisplayTurn,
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

/** A group thread room's id, as opposed to the group's original room id. */
export function isBotGroupThreadId(roomId: string | null | undefined): roomId is string {
  return roomId?.startsWith('bot-group-thread-') === true
}

const WOKEN_OPERATION_PREFIX = 'woken:'

/** The room's operation id for a turn a member opened on its own, which no send in its chat has. */
export const botGroupWokenOperation = (sessionId: string, turnItemId: string): string =>
  `${WOKEN_OPERATION_PREFIX}${sessionId}:${turnItemId}`

/** What a turn leaves on its post once its answer is a line of its own; clients read both as one. */
export const MOVED_GROUP_TURN = ':moved'

export const isBotGroupWokenOperation = (operationId: string): boolean =>
  operationId.startsWith(WOKEN_OPERATION_PREFIX)

/** The group room seat an automation's bot target runs in, if it runs in one. */
export function botGroupRoomSeatOfTarget(
  target: { runsIn: string; chat?: { sessionId: string } } | undefined
): string | undefined {
  const seat = target?.runsIn === 'chat' ? target.chat?.sessionId : undefined
  return isBotGroupMemberSession(seat) ? seat : undefined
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

export type BotGroupNamingReply = {
  operationId: string
  author: BotGroupMessage['author']
  excerpt: (limit: number, unread: boolean, mask?: (text: string) => string) => string
}

/** What a member has not seen: posts and replies since it was last asked (all, if new), newest kept
 *  under the cap. Local replies are keyed by operation; remote answers ride on their post. A command's
 *  turn read none of the room, so it counts for nothing here. */
export function botGroupContext(
  posts: readonly BotGroupMessage[],
  completed: ReadonlyMap<string, string>,
  member:
    | Pick<BotGroupMember, 'botId' | 'sessionId'>
    | { remoteKey: string; maskLocalReferences: (text: string) => string },
  {
    neverReached,
    briefHistory,
    naming
  }: {
    neverReached?: ReadonlySet<string>
    briefHistory?: boolean
    naming?: BotGroupNamingReply
  } = {}
): string {
  const local = 'sessionId' in member ? member : null
  const remoteKey = 'remoteKey' in member ? member.remoteKey : null
  const messages = posts.filter((message) => !message.command)
  // A mark of a turn that never ran marks nothing its member had read.
  const unread = new Set(neverReached)
  messages.forEach(({ turns }) =>
    turns.forEach((turn) => turn.error && unread.add(turn.operationId))
  )
  const seen = messages.findLastIndex((message) =>
    local
      ? message.turns.some(
          (turn) =>
            turn.sessionId === local.sessionId &&
            !turn.mailbox &&
            !unread.has(turn.operationId) &&
            !(
              turn.operationId.endsWith(MOVED_GROUP_TURN) &&
              unread.has(turn.operationId.slice(0, -MOVED_GROUP_TURN.length))
            )
        )
      : remoteMemberAsked(message, remoteKey)
  )
  // The room can carry this reply with a peer answer appended. Identify it by its turn
  // or request before fitting the history, while those ids are still available.
  const mention = naming ? { author: naming.author, text: '' } : undefined
  const lines = messages.slice(Math.max(seen, 0)).flatMap((message, index) => [
    ...((seen !== -1 && index === 0) || !(message.text || message.images?.length)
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
      const text = completed.get(turn.operationId)
      if (!text || turn.botId === local?.botId) {
        return []
      }
      return mention && naming?.operationId === turn.operationId
        ? [mention]
        : [{ author: { kind: 'bot' as const, id: turn.botId, name: turn.botName }, text }]
    }),
    ...remoteAnswerLines(message, remoteKey).map(({ requestId, ...line }) =>
      mention && naming?.operationId === requestId ? mention : line
    )
  ])
  const mask = 'remoteKey' in member ? member.maskLocalReferences : undefined
  const latest = lines.at(-1)
  // Keep the mention in its original place. An already read or off-page request is repeated
  // on its own, without any peer answer from that turn.
  const unreadMention = !!mention && lines.includes(mention)
  if (mention && naming) {
    let reserve = 0
    if (latest && latest !== mention) {
      // Leave space for the latest report even if the naming turn has a long peer answer.
      const half = Math.floor(BRIEF_HISTORY_LIMIT / 2)
      reserve =
        latest.text.length >= half ? half : Math.min(half, JSON.stringify(latest).length + 1)
    }
    const limit = briefHistory ? BRIEF_HISTORY_LIMIT : BOT_GROUP_CONTEXT_MAX
    mention.text = naming.excerpt(limit - reserve, unreadMention, mask)
  }
  if (briefHistory && latest && latest !== mention) {
    const excerpt = briefHistoryExcerpt(
      latest,
      mask,
      mention ? JSON.stringify(mention).length + 1 : 0
    )
    if (excerpt) {
      lines[lines.length - 1] = excerpt
    }
  }
  if (mention && !unreadMention) {
    lines.push(mention)
  }
  return briefHistory
    ? fitBriefHistory(lines, mention)
    : fitBotGroupContext(lines, 0, mask, mention)
}

/** Keep the end of a report that would otherwise displace the whole unread history. */
function briefHistoryExcerpt(
  latest: { author: BotGroupMessage['author']; text: string; images?: readonly unknown[] },
  mask?: (text: string) => string,
  reserved = 0
) {
  const limit = BRIEF_HISTORY_LIMIT - reserved
  const fits = (line: { text: string }) =>
    line.text.length <= limit && JSON.stringify([line]).length <= limit
  if (fits(latest)) {
    return
  }
  // Cutting through a local path first could leave a suffix the remote mask no longer recognizes.
  const text = mask ? mask(latest.text) : latest.text
  const line = { author: latest.author, text, omittedImages: latest.images?.length }
  if (fits(line)) {
    return line
  }
  // Leave room for shorter preceding messages. Escaped text can cost more than one unit per character.
  for (let size = Math.floor(limit / 2); size > 0; size = Math.floor(size / 2)) {
    const excerpt = { ...line, text: sliceTailAtCodeUnitLimit(text, size), truncated: 'start' }
    if (fits(excerpt)) {
      return excerpt
    }
  }
  // If even the author won't fit, leave the omission to the normal fitter.
  return undefined
}

const BRIEF_HISTORY_LINES = 8
const OMITTED_HISTORY = JSON.stringify({ omitted: 'Earlier room messages' })

// Leave room for the notice and its comma even when a handoff fills the budget.
const BRIEF_HISTORY_LIMIT = 4_000 - OMITTED_HISTORY.length - 1

function fitBriefHistory(lines: readonly unknown[], mention?: object): string {
  const tail: string[] = []
  // Charge the required line once, even if an intervening post or the line count cuts us off.
  let pending = mention && JSON.stringify(mention)
  let length = 1 + (pending ? pending.length + 1 : 0)
  for (let index = lines.length - 1; index >= 0; index--) {
    if (pending && lines[index] === mention) {
      tail.push(pending)
      pending = undefined
      continue
    }
    const encoded = JSON.stringify(lines[index]) ?? 'null'
    length += encoded.length + 1
    if (length > BRIEF_HISTORY_LIMIT || tail.length + (pending ? 1 : 0) >= BRIEF_HISTORY_LINES) {
      if (pending) {
        tail.push(pending)
      }
      tail.push(OMITTED_HISTORY)
      break
    }
    tail.push(encoded)
  }
  return `[${tail.toReversed().join(',')}]`
}

/** The serialized room history a member turn quotes, at most. */
export const BOT_GROUP_CONTEXT_MAX = 24_000

/** A line cut shorter than this says too little to keep. */
const SHORTENED_LINE_MIN = 200

/** Room history lines serialized under the context budget, newest first: the first line past it loses
 *  its middle and the ones before go. Always keep the last `kept` lines and the reply
 *  that handed the member its turn, wherever that reply falls. */
export function fitBotGroupContext(
  lines: readonly unknown[],
  kept = 0,
  mask?: (text: string) => string,
  mention?: object
): string {
  const whole = JSON.stringify(lines)
  if (whole.length <= BOT_GROUP_CONTEXT_MAX) {
    return whole
  }
  const tail: string[] = []
  // Count the opening bracket, then each line and its comma or closing bracket.
  let pending = mention && JSON.stringify(mention)
  let room = BOT_GROUP_CONTEXT_MAX - 1 - (pending ? pending.length + 1 : 0)
  let index = lines.length - 1
  for (; index >= 0; index--) {
    if (pending && lines[index] === mention) {
      tail.push(pending)
      pending = undefined
      continue
    }
    const encoded = JSON.stringify(lines[index]) ?? 'null'
    if (encoded.length >= room && index < lines.length - kept) {
      break
    }
    tail.push(encoded)
    room -= encoded.length + 1
  }
  const shortened = index >= 0 ? shortenedLine(lines[index], room - 1, mask) : null
  if (shortened) {
    tail.push(shortened)
  }
  if (pending) {
    tail.push(pending)
  }
  return `[${tail.toReversed().join(',')}]`
}

/** `line` serialized within `room`, its text's start and end around an ellipsis; null when little fits. */
function shortenedLine(
  line: unknown,
  room: number,
  mask?: (text: string) => string
): string | null {
  if (typeof line !== 'object' || !line || !('text' in line) || typeof line.text !== 'string') {
    return null
  }
  // A middle cut can separate a filename from the store path that identifies it.
  const text = mask ? mask(line.text) : line.text
  if (text !== line.text) {
    const masked = JSON.stringify({ ...line, text })
    if (masked.length <= room) {
      return masked
    }
  }
  const cut = (length: number): string =>
    JSON.stringify({
      ...line,
      text: `${sliceAtCodeUnitLimit(text, Math.floor(length / 2))}…${sliceTailAtCodeUnitLimit(text, Math.floor(length / 2))}`
    })
  // Color codes and quotes take several characters each when encoded, so look for the longest cut that fits.
  let fits = 0
  let tooLong = Math.min(text.length, room) + 1
  while (tooLong - fits > 1) {
    const length = Math.floor((fits + tooLong) / 2)
    if (cut(length).length <= room) {
      fits = length
    } else {
      tooLong = length
    }
  }
  return fits < SHORTENED_LINE_MIN ? null : cut(fits)
}

import type { Bot } from '../../bot-types'
import { buildSearchFoldIndex, foldSearchText } from '../../locale-lowercase-index'
import { replaceImageReferences } from '../../native-chat/attachments/native-chat-image-reference'
import {
  blankIndentedMentions,
  maskGroupMentionData,
  readReplyMentionProseSync
} from './bot-group-mention-prose'
import type { BotGroup, BotGroupRemoteMember } from './bot-group-schema'
import { botGroupCompactCommand } from './bot-group-compact-command'
import { mentionStarts } from './bot-group-mention-starts'
import { addressBotReply } from './bot-group-reply-address'
import { BotFailureError } from '../core/bot-failure-copy'

export { blankIndentedMentions }

type Room = Pick<BotGroup, 'members' | 'replyMode'> & {
  remoteMembers?: readonly Pick<BotGroupRemoteMember, 'environmentId' | 'botId' | 'name'>[]
  /** The room's host is older, so a draft shows who that host will reach. */
  legacyMentionEnds?: boolean
}
type Named = Pick<Bot, 'id' | 'name'>

export type BotGroupMention = {
  start: number
  end: number
  /** Part of the address list the text opens with. */
  leading: boolean
  match: 'member' | 'everyone' | 'ambiguous' | 'none'
  ids: readonly string[]
}

const EVERYONE = '@everyone'
// How a host without `bots.group-mention-punctuation.v1` ends a name.
const LEGACY_MENTION_END = /^(?:$|[\s,:;!?)]|\.(?:\s|$))/u
// Full-width `，、：！？`, escaped: the orcad bundle must stay ASCII.
const LEADING_GAP = /^[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]*$/u
// CJK runs the next word, or full-width punctuation (`，、。：；！？）`), straight onto a name.
const CJK = String.raw`\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}`
const GLUED = String.raw`[${CJK}\uFF0C\u3001\u3002\uFF1A\uFF1B\uFF01\uFF1F\uFF09]`
const GLUED_END = new RegExp(`^${GLUED}`, 'u')
const DOTS = String.raw`[.\u2026]*`
const NAME_STOP = String.raw`$|[\s,:;!?)\u2013\u2014]`
const NAME_TAIL = `${DOTS}(?:${NAME_STOP}|[*_]+${DOTS}(?:${NAME_STOP}|${GLUED}))`
const NAME_END = new RegExp(`^${NAME_TAIL}`, 'u')
// A possessive addresses its bot only where the post opens; later it talks about the bot.
const LEADING_NAME_END = new RegExp(String.raw`^(?:['\u2019][sS])?${NAME_TAIL}`, 'u')
// `logs/**`, `arr[@x]`: a marker or bracket glued to code opens nothing.
const NOT_CODE = String.raw`(?<![\p{L}\p{N}/)\]](?<![${CJK}]))`
const BRACKETED = new RegExp(String.raw`(?<=${NOT_CODE}\[)@`, 'uy')
const BRACKET_END = /^\](?!:)/u
// Waking the whole room takes a plain end, or the same stars on both sides.
const EVERYONE_STOP = String.raw`${DOTS}(?:$|[\s,:;!?)])`
const EVERYONE_END = new RegExp(`^${EVERYONE_STOP}`, 'u')
const STARRED_EVERYONE = new RegExp(
  String.raw`(?<=${NOT_CODE}(?<!\*)(\*+))@everyone\1(?:${EVERYONE_STOP}|${GLUED})`,
  'iuy'
)
// A reply's `@Name` ends wherever no word character follows, or at glued CJK as in messages.
const REPLY_MENTION_END = /^(?![\p{L}\p{N}_])/u
const QUOTED_ROOM_HISTORY = /<quoted_room_history>[\s\S]*?(?:<\/quoted_room_history>|(?![\s\S]))/gu

// One reused list per `@`: a longer name resets it, a tie appends.
function putCandidate(list: string[] | undefined, id: string, reset: boolean): string[] {
  const candidates = list ?? []
  candidates.length = reset ? 0 : candidates.length
  candidates.push(id)
  return candidates
}

function matchesAt(pattern: RegExp, text: string, at: number): boolean {
  pattern.lastIndex = at
  return pattern.test(text)
}

/** Every `@` in `text` that could address someone: the longest member name it spells, `@everyone`,
 *  or `none` with the unmatched `@word`. Send, draft and display all read mentions through this. */
export function botGroupMentions(
  text: string,
  members: readonly Named[],
  everyone: readonly string[],
  nameEnd?: RegExp
): BotGroupMention[] {
  const mentions: BotGroupMention[] = []
  const foldedText = foldSearchText(text)
  const foldedNames = members.map((bot) => foldSearchText(bot.name))
  // Offsets move only when folding dropped a combining dot; the per-character index is slow.
  const offsets = foldedText.length === text.length ? null : buildSearchFoldIndex(text)
  const starts = offsets?.originalStartByNormalizedOffset
  const ends = offsets?.originalEndByNormalizedOffset
  let foldedStart = 0
  let leadingEnd: number | null = 0
  for (const { start, wordEnd, inLink } of mentionStarts(text)) {
    const previousEnd = mentions.at(-1)?.end ?? -1
    // Matches never overlap: an `@` inside a name already matched is part of that name. One in a
    // link counts only right after a mention (`@Alice/@Bob`).
    if (start < previousEnd || (inLink && wordEnd > previousEnd)) {
      continue
    }
    foldedStart = starts ? starts.indexOf(start, foldedStart) : start
    const rest = text.slice(start)
    const leading: boolean = leadingEnd !== null && LEADING_GAP.test(text.slice(leadingEnd, start))
    const memberEnd = nameEnd ?? (leading ? LEADING_NAME_END : NAME_END)
    const bracketed = !nameEnd && matchesAt(BRACKETED, text, start)
    // A separator (`memberEnd`) ends any name spelled here; a glued end only the longest (`@Sage봇x`).
    let longestSpelled = 0
    let strongLength = -1
    let gluedLength = -1
    let strong: string[] | undefined, glued: string[] | undefined
    for (const [index, bot] of members.entries()) {
      if (!foldedText.startsWith(foldedNames[index], foldedStart + 1)) {
        continue
      }
      // As spelled in `text`, which may differ in length from the stored name.
      const foldedLength = foldedNames[index].length
      const length = ends ? ends[foldedStart + foldedLength] - start - 1 : foldedLength
      longestSpelled = Math.max(longestSpelled, length)
      const after = rest.slice(1 + length)
      // A shorter separated name falls through but is shorter than `longestSpelled` too.
      const ended = memberEnd.test(after) || (bracketed && BRACKET_END.test(after))
      if (ended && length >= strongLength) {
        strong = putCandidate(strong, bot.id, length > strongLength)
        strongLength = length
      } else if (length >= longestSpelled && GLUED_END.test(after)) {
        glued = putCandidate(glued, bot.id, length > gluedLength)
        gluedLength = length
      }
    }
    const best = gluedLength === longestSpelled ? glued : strong
    const longest = gluedLength === longestSpelled ? gluedLength : strongLength
    const broadcast =
      /^@everyone/iu.test(rest) &&
      ((nameEnd ?? EVERYONE_END).test(rest.slice(EVERYONE.length)) ||
        (!nameEnd && matchesAt(STARRED_EVERYONE, text, start)) ||
        (EVERYONE.length - 1 >= longestSpelled && GLUED_END.test(rest.slice(EVERYONE.length))))
    // A member name spelled here (`Everyone Helper`) wins; one named exactly `Everyone` is ambiguous.
    const clash = broadcast && longest === EVERYONE.length - 1
    const mention: BotGroupMention =
      broadcast && best === undefined
        ? { start, end: start + EVERYONE.length, leading, match: 'everyone', ids: everyone }
        : best !== undefined
          ? {
              start,
              end: start + 1 + longest,
              leading,
              match: best.length > 1 || clash ? 'ambiguous' : 'member',
              ids: best
            }
          : {
              start,
              // Up to the next `@`, so an unknown name never swallows a mention right after it.
              end: start + (/^@[^\s@]*/u.exec(rest)?.[0].length ?? 1),
              leading,
              match: 'none',
              ids: []
            }
    mentions.push(mention)
    leadingEnd = leading ? mention.end : null
  }
  return mentions
}

/** A remote member's id in mentions and audiences (as `botGroupRemoteKey`): bot ids are unique only
 *  per computer, so a remote one never collides with a local id. */
export function remoteMemberKey(member: Pick<BotGroupRemoteMember, 'environmentId' | 'botId'>) {
  return `remote:${member.environmentId}:${member.botId}`
}

type RoomRoster = Pick<Room, 'members' | 'remoteMembers' | 'legacyMentionEnds'>

/** The room's members as mentions name them: local bots by id, remote ones by their key. */
function roomNamed(group: RoomRoster, bots: readonly Named[]): Named[] {
  return [
    ...bots.filter((bot) => group.members.some((member) => member.botId === bot.id)),
    ...(group.remoteMembers ?? []).map((member) => ({
      id: remoteMemberKey(member),
      name: member.name
    }))
  ]
}

function roomMemberIds(group: RoomRoster): string[] {
  return [
    ...group.members.map((member) => member.botId),
    ...(group.remoteMembers ?? []).map(remoteMemberKey)
  ]
}

/** Every mention in `text` that could address the room; code, quotes and file paths address no one. */
export function roomMentions(
  text: string,
  group: RoomRoster,
  bots: readonly Named[],
  nameEnd?: RegExp,
  reply = false
): BotGroupMention[] {
  return botGroupMentions(
    maskGroupMentionData(text, reply),
    roomNamed(group, bots),
    roomMemberIds(group),
    nameEnd ?? (group.legacyMentionEnds ? LEGACY_MENTION_END : undefined)
  )
}

/** The other members a member's reply hands off to, each with where it is first named: every
 *  `@Name` outside quoted strings and quoted history, in order. `prose` already has its Markdown
 *  code and block quotes blanked in place; a name in its `linkData` (ordered ranges) is not shown
 *  and hands off to no one. `@everyone` and an ambiguous name reach no one; the
 *  speaker never itself. */
export function botGroupReplyMentions(
  prose: string,
  group: RoomRoster,
  bots: readonly Named[],
  speakerId: string,
  linkData: readonly (readonly [start: number, end: number])[] = []
): { id: string; start: number }[] {
  const unquoted = prose.replace(QUOTED_ROOM_HISTORY, (span) => ' '.repeat(span.length))
  const named = new Map<string, number>()
  // Names are matched against the whole room, so "@Sage Bot" never wakes a local "Sage"; but a
  // hand-off wakes only this computer's members: a remote member is never asked by another bot.
  const local = new Set(group.members.map((member) => member.botId))
  let nextLink = 0
  for (const mention of roomMentions(unquoted, group, bots, REPLY_MENTION_END, true)) {
    while (nextLink < linkData.length && linkData[nextLink][1] <= mention.start) {
      nextLink++
    }
    if (nextLink < linkData.length && linkData[nextLink][0] <= mention.start) {
      continue
    }
    const [id] = mention.ids
    if (
      mention.match === 'member' &&
      id !== undefined &&
      local.has(id) &&
      id !== speakerId &&
      !named.has(id)
    ) {
      named.set(id, mention.start)
    }
  }
  return [...named].map(([id, start]) => ({ id, start }))
}

/** Synchronous pending reply-handoff mentions using the same prose and link-data rules as `handOffGroupMentions`. */
export function botGroupPendingReplyMentions(
  reply: string,
  group: RoomRoster,
  bots: readonly Named[],
  speakerId: string
): { id: string; start: number }[] {
  const { prose, linkData } = readReplyMentionProseSync(reply)
  return botGroupReplyMentions(prose, group, bots, speakerId, linkData)
}

/** Who the room's reply mode reaches when no one is mentioned; a default that left reaches no one. */
function replyModeAudience(group: Room): string[] {
  const { replyMode } = group
  const members = roomMemberIds(group)
  return replyMode.kind === 'all'
    ? members
    : replyMode.kind === 'bot' && members.includes(replyMode.botId)
      ? [replyMode.botId]
      : []
}

const unique = (mentions: readonly BotGroupMention[]) => [
  ...new Set(mentions.flatMap((mention) => mention.ids))
]

/** `draft` prefixed to address `botId` by its current name; unchanged once it left the room, so an
 *  old turn's reply never reaches whoever now holds its historical name. */
export function botGroupReplyDraft(
  botId: string,
  draft: string,
  group: Room,
  bots: readonly Named[]
): string {
  const room = roomNamed(group, bots)
  const name = room.find((member) => member.id === botId)?.name
  return name ? addressBotReply(name, draft, room) : draft
}

/** A quoted reply to `botId`'s message: an explicit mention wins, an unaddressed draft gets the
 *  member's current name at send time, and a member that left the room leaves the
 *  draft to the room's default. `null` when that name is ambiguous. */
export function botGroupQuotedReplyDraft(
  botId: string,
  draft: string,
  group: Room,
  bots: readonly Named[]
): string | null {
  const audience = botGroupDraftAudience(draft, group, bots)
  if (audience === 'invalid' || audience.addressed) {
    return draft
  }
  const addressed = botGroupReplyDraft(botId, draft, group, bots)
  return addressed === draft || botGroupSingleRecipient(addressed, group, bots) === botId
    ? addressed
    : null
}

/** A leading address list must name members; a later member `@` also addresses it, and an unknown
 *  `@word` past the leading list stays plain text. */
export function botGroupAudience(text: string, group: Room, bots: readonly Named[]): string[] {
  const mentions = roomMentions(text, group, bots)
  if (mentions.some((mention) => mention.match === 'ambiguous')) {
    throw new BotFailureError('groupMentionAmbiguous')
  }
  if (mentions.some((mention) => mention.leading && mention.match === 'none')) {
    throw new BotFailureError('groupMentionUnavailable')
  }
  const targets = unique(mentions)
  if (targets.length > 0) {
    return targets
  }
  const fallback = replyModeAudience(group)
  if (group.replyMode.kind === 'bot' && fallback.length === 0) {
    throw new BotFailureError('groupReplierNotMember')
  }
  return fallback
}

/** Who a draft reaches; `addressed` once it mentions someone. A mention still being typed at the
 *  end reaches no one yet. `noCommand`: it carries images the text doesn't show, or its host is too
 *  old to run one. */
export function botGroupDraftAudience(
  draft: string,
  group: Room,
  bots: readonly Named[],
  noCommand = false
): { ids: string[]; addressed: boolean } | 'invalid' {
  const typed = blankIndentedMentions(draft)
  const prose = replaceImageReferences(typed, () => '')
  const all = roomMentions(prose, group, bots)
  const compact = noCommand || prose !== typed ? null : botGroupCompactCommand(prose, all)
  const mentions = all.filter(
    ({ match, start, end }) =>
      start < (compact?.at ?? Infinity) && !(match === 'none' && end === prose.length)
  )
  if (
    mentions.some(
      (mention) => mention.match === 'ambiguous' || (mention.leading && mention.match === 'none')
    )
  ) {
    return 'invalid'
  }
  const ids = unique(mentions)
  return ids.length > 0
    ? { ids, addressed: true }
    : { ids: replyModeAudience(group), addressed: false }
}

export type BotGroupLabelTranslate = (
  key: string,
  fallback: string,
  values?: { count: number }
) => string

/** The Replies control's words for a draft's audience, in the caller's language. */
export function formatBotGroupAudience(
  audience: ReturnType<typeof botGroupDraftAudience>,
  group: Room,
  bots: readonly Named[],
  t: BotGroupLabelTranslate
): string {
  if (audience === 'invalid') {
    return t('bots.groups.correctMention', 'Correct mention')
  }
  const { ids } = audience
  if (!audience.addressed && group.replyMode.kind === 'all') {
    return t('bots.groups.allBots', 'All bots')
  }
  if (ids.length === 0) {
    return t('bots.groups.onlyWhenMentioned', 'Only when mentioned')
  }
  if (ids.length === 1) {
    // A remote member is named by its key, so it is found among the room's members, not this
    // computer's bots.
    return (
      roomNamed(group, bots).find((bot) => bot.id === ids[0])?.name ??
      t('bots.groups.unavailableBot', 'Unavailable bot')
    )
  }
  return ids.length === roomMemberIds(group).length
    ? t('bots.groups.allBotsCount', 'All bots · {{count}}', { count: ids.length })
    : t('bots.groups.mentionedCount', '{{count}} mentioned', { count: ids.length })
}

/** The one bot a draft reaches, whose model and permissions the composer can show. */
export function botGroupSingleRecipient(
  draft: string,
  group: Room,
  bots: readonly Named[]
): string | null {
  const audience = botGroupDraftAudience(draft, group, bots)
  return audience !== 'invalid' && audience.ids.length === 1 ? audience.ids[0] : null
}

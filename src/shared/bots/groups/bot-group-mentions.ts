import type { Bot } from '../../bot-types'
import { buildSearchFoldIndex, foldSearchText } from '../../locale-lowercase-index'
import { INDENTED_CODE } from '../../markdown/markdown-code-span-scanner'
import { getMarkdownFenceRanges } from '../../markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '../../markdown/markdown-indented-code-cursor'
import { replaceImageReferences } from '../../native-chat/attachments/native-chat-image-reference'
import { NATIVE_CHAT_QUOTED_FILE_REFERENCE } from '../../native-chat/input/composer/agent-image-paste'
import type { BotGroup, BotGroupRemoteMember } from './bot-group-schema'
import { botGroupCompactCommand } from './bot-group-compact-command'
import { mentionStarts } from './bot-group-mention-starts'
import { addressBotReply } from './bot-group-reply-address'
import { BotFailureError } from '../core/bot-failure-copy'

type Room = Pick<BotGroup, 'members' | 'replyMode'> & {
  remoteMembers?: readonly Pick<BotGroupRemoteMember, 'environmentId' | 'botId' | 'name'>[]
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
const MENTION_END = /^(?:$|[\s,:;!?)]|\.(?:\s|$))/u
// Full-width `，、：！？`, escaped: the orcad bundle must stay ASCII.
const LEADING_GAP = /^[\s,:!?\uFF0C\u3001\uFF1A\uFF01\uFF1F]*$/u
// CJK runs the next word, or full-width punctuation (`，、。：；！？）`), straight onto a name.
const GLUED_END =
  /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\uFF0C\u3001\u3002\uFF1A\uFF1B\uFF01\uFF1F\uFF09]/u
// A reply's `@Name` ends wherever no word character follows, or at glued CJK as in messages.
const REPLY_MENTION_END = /^(?![\p{L}\p{N}_])/u
const QUOTED_ROOM_HISTORY = /<quoted_room_history>[\s\S]*?(?:<\/quoted_room_history>|(?![\s\S]))/gu
// A parsed reply's code and block quotes come blanked already; its quoted strings stay data.
const QUOTED_STRINGS = /\u201c[^\u201d]*\u201d|"[^"\n]*"/gu
// Code and quoted prose is data, never an address; blanked to keep every offset in place.
// Three or more backticks that open a line or list item, with no other backtick on that line, run to
// the next run at least as long; all others pair as plain ```. The cap keeps failed searches linear.
// `~~~` fences only from the start of a line or list item, up to a `~~~` later on that line or a
// line led by as many tildes.
const UNADDRESSED_PROSE =
  /(?=```)(?<=^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(?<ticks>`{3,20})(?![^\n]*`)[\s\S]*?(?<!`)\k<ticks>(?:`+(?!\S))?|```[\s\S]*?(?:```|(?![\s\S]))|(?<!`)``(?!`)[^\n]*?(?<!`)``(?!`)|`[^`\n]*`|^[ \t]*>.*$|\u201c[^\u201d]*\u201d|"[^"\n]*"|(?=~~~)(?<=^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*)(?<fence>~+)(?:[^\n]*?~~~|[\s\S]*?(?:^[ \t]*\k<fence>|(?![\s\S])))/gmu
// A file's `@path`, as drops and attachments write it, is data too. A quoted one is blanked first,
// so a stray quote before it never pairs with its opening quote.
const QUOTED_FILE_REFERENCES = new RegExp(NATIVE_CHAT_QUOTED_FILE_REFERENCE, 'gu')
// A rooted one shares a left-to-right pass with prose, so whichever span opens first owns its
// closing quote or backtick.
const withFileReferences = (unaddressed: RegExp) =>
  new RegExp(`@(?:[\\\\/~]|[a-zA-Z]:[\\\\/])\\S*|${unaddressed.source}`, 'gmu')
const UNADDRESSED_TEXT = withFileReferences(UNADDRESSED_PROSE)
const UNADDRESSED_REPLY = withFileReferences(QUOTED_STRINGS)
const INDENTED_LINE = new RegExp(`${INDENTED_CODE.source}.*`, 'gm')
// Only a blank line ends a quote: indented text right under one continues it.
const LEADING_QUOTE = /^\s*(?:(?:>.*\r?\n[ \t]*)+\r?\n\s*)*/u
const blank = (span: string) => ' '.repeat(span.length)

/** Typed `text` with every `@` in its indented code blanked; the rest stays, as a fence or quote may
 *  end there. The first words, also those after a reply's quote, are never code: a send trims its
 *  text, and the preview sees the draft without the quote. Run it before image markers go: the
 *  spaces they leave are no indent. */
export function blankIndentedMentions(text: string): string {
  const words = text.replace(LEADING_QUOTE, '')
  const first = text.length - words.length
  let inCode: ReturnType<typeof createMarkdownIndentedCodeCursor> | undefined
  return text.replace(INDENTED_LINE, (line, offset: number) => {
    if (offset <= first) {
      return line
    }
    inCode ??= createMarkdownIndentedCodeCursor(words, getMarkdownFenceRanges(words))
    return inCode(offset - first) ? line.replaceAll('@', ' ') : line
  })
}

// One reused list per `@`: a longer name resets it, a tie appends.
function putCandidate(list: string[] | undefined, id: string, reset: boolean): string[] {
  const candidates = list ?? []
  candidates.length = reset ? 0 : candidates.length
  candidates.push(id)
  return candidates
}

/** Every `@` in `text` that could address someone: the longest member name it spells, `@everyone`,
 *  or `none` with the unmatched `@word`. Send, draft and display all read mentions through this. */
export function botGroupMentions(
  text: string,
  members: readonly Named[],
  everyone: readonly string[],
  nameEnd = MENTION_END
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
    // A separator (`nameEnd`) ends any name spelled here; a glued end only the longest (`@Sage봇x`).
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
      if (nameEnd.test(after) && length >= strongLength) {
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
      (nameEnd.test(rest.slice(EVERYONE.length)) ||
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

type RoomRoster = Pick<Room, 'members' | 'remoteMembers'>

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
  unaddressed = UNADDRESSED_TEXT
): BotGroupMention[] {
  return botGroupMentions(
    text.replace(QUOTED_FILE_REFERENCES, blank).replace(unaddressed, blank),
    roomNamed(group, bots),
    roomMemberIds(group),
    nameEnd
  )
}

/** The other members a member's reply hands off to, each with where it is first named: every
 *  `@Name` outside quoted strings and quoted history, in order. `prose` already has its Markdown
 *  code and block quotes blanked in place. `@everyone` and an ambiguous name reach no one; the
 *  speaker never itself. */
export function botGroupReplyMentions(
  prose: string,
  group: RoomRoster,
  bots: readonly Named[],
  speakerId: string
): { id: string; start: number }[] {
  const unquoted = prose.replace(QUOTED_ROOM_HISTORY, blank)
  const named = new Map<string, number>()
  // Names are matched against the whole room, so "@Sage Bot" never wakes a local "Sage"; but a
  // hand-off wakes only this computer's members: a remote member is never asked by another bot.
  const local = new Set(group.members.map((member) => member.botId))
  for (const mention of roomMentions(unquoted, group, bots, REPLY_MENTION_END, UNADDRESSED_REPLY)) {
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
 *  member's name as `botGroupReplyDraft` would put it, and a member that left the room leaves the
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

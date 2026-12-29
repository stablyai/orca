import { polyphonic } from 'pinyin-pro'
import {
  buildContextualLocaleLowercaseIndex,
  type LocaleLowercaseIndex
} from '../../locale-lowercase-index'

/** A matched run in a name or detail, as UTF-16 offsets into the original text. */
export type NativeChatMentionHit = { start: number; length: number }

/** 0 is bare `@`; 1 the name equals the query; 2 the name starts with it; 3 a later name word does;
 *  4 the pinyin of a name matches; 5 only what the member is for matches. */
export type NativeChatMentionTier = 0 | 1 | 2 | 3 | 4 | 5

export type NativeChatRoomMemberMatch = {
  value: string
  name: string
  tier: NativeChatMentionTier
  nameHits: readonly NativeChatMentionHit[]
  /** Listed but not pickable (a paused bot). */
  unavailable: boolean
}

/** `recentKey` keys recency so a renamed bot keeps its place; the name stands in when absent. */
export type RankableMember = {
  name: string
  key?: string
  recentKey?: string
  detail?: string
  unavailable?: string
}

type Word = LocaleLowercaseIndex & { start: number }
type PreparedMember = {
  name: string
  folded: LocaleLowercaseIndex
  words: Word[]
  compact: string
  sortKey: string
}

/** Leading path prefixes suppress bot discovery while keeping mid-word `/` like `@UI/UX` mixed. */
export const EXPLICIT_MENTION_FILE_PATH_PREFIX = /^(?:\.\.?\/|\/|\\)/
export const isExplicitMentionFilePathQuery = (q: string): boolean =>
  EXPLICIT_MENTION_FILE_PATH_PREFIX.test(q)

/** Lowercase for matching. Final and medial sigma compare equal, so `@ΟΣ` (folded to `ος`) still
 *  starts `ΟΣΚΑΡ` (`οσκαρ`); both are one UTF-16 unit, so hit offsets are unchanged. */
function fold(text: string): LocaleLowercaseIndex {
  const index = buildContextualLocaleLowercaseIndex(text)
  return index.text.includes('ς') ? { ...index, text: index.text.replaceAll('ς', 'σ') } : index
}

/** Space, `-`, `_`, `.`, `/` and any other punctuation split words. */
const WORD = /[\p{L}\p{N}\p{M}]+/gu
// Scripts written without spaces can't be split into words, so they fall back to substring matching.
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const RECENT_SECTION = 3
// Joining a longer query to name words is never a real name, and bounds the backtracking.
const MAX_JOINED = 64

function wordsOf(text: string): Word[] {
  return Array.from(text.matchAll(WORD), (match) => ({
    ...fold(match[0]),
    start: match.index
  }))
}

function originalHit(
  text: LocaleLowercaseIndex,
  start: number,
  length: number,
  offset = 0
): NativeChatMentionHit {
  const originalStart = text.originalStartByNormalizedOffset?.[start] ?? start
  const end = text.originalEndByNormalizedOffset?.[start + length - 1] ?? start + length
  return { start: offset + originalStart, length: end - originalStart }
}

const preparedMembers = new WeakMap<RankableMember, PreparedMember>()

function prepareMember(member: RankableMember): PreparedMember {
  const cached = preparedMembers.get(member)
  if (cached?.name === member.name) {
    return cached
  }
  const words = wordsOf(member.name)
  const texts = words.map((word) => word.text)
  const prepared = {
    name: member.name,
    folded: fold(member.name),
    words,
    compact: texts.join(''),
    sortKey: texts.join(' ')
  }
  preparedMembers.set(member, prepared)
  return prepared
}

function matchUnspaced(
  text: string | LocaleLowercaseIndex,
  raw: string
): NativeChatMentionHit | null {
  if (!UNSPACED_SCRIPT.test(raw)) {
    return null
  }
  const normalized = typeof text === 'string' ? fold(text) : text
  const index = normalized.text.indexOf(raw)
  return index === -1 ? null : originalHit(normalized, index, raw.length)
}

function matchPinyinName(
  name: string,
  query: string
): { tier: 4; hits: NativeChatMentionHit[] } | null {
  if (!/\p{Script=Han}/u.test(name)) {
    return null
  }
  // Keep each possible query offset after a character (差 can consume "cha" or "chai").
  for (const run of name.matchAll(/\p{Script=Han}+/gu)) {
    const readings = polyphonic(run[0], { type: 'array', toneType: 'none', v: true })
    let starts = new Map<number, number>()
    let at = run.index
    for (const [index, char] of Array.from(run[0]).entries()) {
      starts.set(0, at)
      const next = new Map<number, number>()
      for (const [offset, start] of starts) {
        const rest = query.slice(offset)
        for (const syllable of readings[index]) {
          if (syllable.startsWith(rest)) {
            return { tier: 4, hits: [{ start, length: at + char.length - start }] }
          }
          if (rest.startsWith(syllable)) {
            next.set(offset + syllable.length, start)
          }
        }
      }
      starts = next
      at += char.length
    }
  }
  return null
}

/** Each query word starts a name word, in order. */
function matchWordStarts(words: readonly Word[], query: readonly string[]): number[] | null {
  const at: number[] = []
  let from = 0
  for (const part of query) {
    let found = -1
    for (let index = from; index < words.length; index++) {
      if (words[index].text.startsWith(part)) {
        found = index
        break
      }
    }
    if (found < 0) {
      return null
    }
    at.push(found)
    from = found + 1
  }
  return at
}

/** A run-together query (`engneil`) split across consecutive name words, each giving a prefix.
 *  Failed (word, offset) states are remembered, so a near-miss costs words × query length. */
function matchJoined(
  words: readonly Word[],
  compact: string
): { first: number; hits: NativeChatMentionHit[] } | null {
  if (compact.length === 0 || compact.length > MAX_JOINED) {
    return null
  }
  const failed = new Set<number>()
  const from = (index: number, offset: number): NativeChatMentionHit[] | null => {
    if (offset === compact.length) {
      return []
    }
    const word = words[index]
    const state = index * (compact.length + 1) + offset
    if (!word || failed.has(state)) {
      return null
    }
    let shared = 0
    while (
      shared < word.text.length &&
      offset + shared < compact.length &&
      word.text[shared] === compact[offset + shared]
    ) {
      shared++
    }
    for (let take = shared; take > 0; take--) {
      const tail = from(index + 1, offset + take)
      if (tail) {
        return [originalHit(word, 0, take, word.start), ...tail]
      }
    }
    failed.add(state)
    return null
  }
  for (let first = 0; first < words.length; first++) {
    const hits = from(first, 0)
    if (hits) {
      return { first, hits }
    }
  }
  return null
}

function matchName(
  prepared: PreparedMember,
  query: readonly string[],
  compact: string,
  raw: string
): { tier: 1 | 2 | 3; hits: NativeChatMentionHit[] } | null {
  const { name, words, folded } = prepared
  const exact = prepared.compact === compact
  const at = matchWordStarts(words, query)
  if (at) {
    return {
      tier: exact ? 1 : at[0] === 0 ? 2 : 3,
      hits: at.map((index, position) =>
        originalHit(words[index], 0, query[position].length, words[index].start)
      )
    }
  }
  // Only a single query word may run together; typed boundaries (`eng ne il`) stay boundaries.
  const joined = query.length === 1 ? matchJoined(words, compact) : null
  if (joined) {
    return { tier: exact ? 1 : joined.first === 0 ? 2 : 3, hits: joined.hits }
  }
  const hit = matchUnspaced(folded, raw)
  return hit
    ? { tier: hit.start === 0 ? (name.length === hit.length ? 1 : 2) : 3, hits: [hit] }
    : null
}

/** Every query word starts a distinct detail word, in any order; a 1–2 letter query must be a whole
 *  word, so `@pr` finds "(PR)" but not "product". */
function matchDetail(
  detail: string,
  query: readonly string[],
  whole: boolean,
  raw: string
): boolean {
  const words = wordsOf(detail)
  const fits = (part: string, word: Word): boolean =>
    whole ? word.text === part : word.text.startsWith(part)
  // Bipartite matching (augmenting paths), so `rev reviewing` finds "reviewing review" whatever the order.
  const partOfWord = new Map<number, number>()
  const assign = (part: number, seen: Set<number>): boolean => {
    for (let index = 0; index < words.length; index++) {
      if (seen.has(index) || !fits(query[part], words[index])) {
        continue
      }
      seen.add(index)
      const holder = partOfWord.get(index)
      if (holder === undefined || assign(holder, seen)) {
        partOfWord.set(index, part)
        return true
      }
    }
    return false
  }
  return (
    (query.length > 0 && query.every((_, part) => assign(part, new Set()))) ||
    matchUnspaced(detail, raw) !== null
  )
}

/** Whether a pickable member's name matches, the only thing that keeps a query with a space open. */
export function nativeChatRoomNameMatches(
  members: readonly RankableMember[],
  query: string
): boolean {
  const words = wordsOf(query).map((word) => word.text)
  const compact = words.join('')
  const raw = fold(query.trim()).text
  // A finished name plus a space is message text; an unfinished one (`@eng `) still needs the list.
  if (
    /\s$/.test(query) &&
    members.some((member) => !member.unavailable && prepareMember(member).folded.text === raw)
  ) {
    return false
  }
  return (
    compact.length > 0 &&
    members.some(
      (member) => !member.unavailable && matchName(prepareMember(member), words, compact, raw)
    )
  )
}

/** Members an `@` query lists, best first, and how many lead as "Recent".
 *
 *  Names match by word starts: `@eng n`, `@eng-n` and `@engn` all find "Eng - Neil". Tiers: the name
 *  equals the query, then starts with it, then a later word does. Pinyin follows direct name hits
 *  and leaves the purpose fallback available. Within a tier the most recent (`recent`, member keys
 *  newest first) lead, then A–Z. Paused members always come last. Bare `@` lists up to three recent
 *  pickable members first, then everyone A–Z. */
export function rankNativeChatRoomMembers(
  members: readonly RankableMember[],
  query: string,
  recent: readonly string[] = []
): { matches: NativeChatRoomMemberMatch[]; recentCount: number } {
  const byValue = new Map<string, { p: PreparedMember; r: number }>()
  for (const member of members) {
    const index = recent.indexOf(member.recentKey ?? member.name)
    byValue.set(member.key ?? member.name, {
      p: prepareMember(member),
      r: index === -1 ? recent.length : index
    })
  }
  const byName = (a: NativeChatRoomMemberMatch, b: NativeChatRoomMemberMatch): number =>
    (byValue.get(a.value)?.p.sortKey ?? '').localeCompare(byValue.get(b.value)?.p.sortKey ?? '')
  const words = wordsOf(query).map((word) => word.text)
  const compact = words.join('')
  const raw = fold(query.trim()).text
  // The name exactly as typed, punctuation included, leads names equal only once it is ignored.
  const literal = (match: NativeChatRoomMemberMatch): boolean =>
    match.tier === 1 && byValue.get(match.value)?.p.folded.text === raw
  const order = (a: NativeChatRoomMemberMatch, b: NativeChatRoomMemberMatch): number =>
    Number(a.unavailable) - Number(b.unavailable) ||
    a.tier - b.tier ||
    Number(literal(b)) - Number(literal(a)) ||
    (byValue.get(a.value)?.r ?? recent.length) - (byValue.get(b.value)?.r ?? recent.length) ||
    byName(a, b)
  const wholeDetailWords = compact.length < 3
  const entry = (
    member: RankableMember,
    tier: NativeChatMentionTier,
    nameHits: readonly NativeChatMentionHit[] = []
  ): NativeChatRoomMemberMatch => ({
    name: member.name,
    value: member.key ?? member.name,
    tier,
    nameHits,
    unavailable: Boolean(member.unavailable)
  })

  if (raw.length === 0) {
    const leading = recent
      .map((key) =>
        members.find((member) => (member.recentKey ?? member.name) === key && !member.unavailable)
      )
      .filter((member): member is RankableMember => member !== undefined)
      .slice(0, RECENT_SECTION)
    const rest = members
      .filter((member) => !leading.includes(member))
      .map((member) => entry(member, 0))
      .sort((a, b) => Number(a.unavailable) - Number(b.unavailable) || byName(a, b))
    return {
      matches: [...leading.map((member) => entry(member, 0)), ...rest],
      recentCount: leading.length
    }
  }
  if (compact.length === 0 && !UNSPACED_SCRIPT.test(raw)) {
    return { matches: [], recentCount: 0 }
  }

  const pinyin =
    query.length <= MAX_JOINED && /^[a-zü]+$/i.test(query)
      ? query.toLowerCase().replaceAll('ü', 'v')
      : null
  const named: NativeChatRoomMemberMatch[] = []
  const namedValues = new Set<string>()
  for (const member of members) {
    const value = member.key ?? member.name
    const match =
      matchName(byValue.get(value)!.p, words, compact, raw) ??
      (pinyin ? matchPinyinName(member.name, pinyin) : null)
    if (match) {
      named.push(entry(member, match.tier, match.hits))
      namedValues.add(value)
    }
  }
  // Only a pickable direct name match hides what other members are for.
  if (named.some((match) => !match.unavailable && match.tier < 4)) {
    return { matches: named.sort(order), recentCount: 0 }
  }
  const described = members.flatMap((member) =>
    member.detail &&
    !namedValues.has(member.key ?? member.name) &&
    matchDetail(member.detail, words, wholeDetailWords, raw)
      ? [entry(member, 5)]
      : []
  )
  return { matches: [...named, ...described].sort(order), recentCount: 0 }
}

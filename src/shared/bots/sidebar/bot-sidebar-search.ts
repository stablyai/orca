// Match a name first, then a bot’s purpose or a group’s members.
// Case- and accent-insensitive substring or word-prefix matching, with no typo tolerance:
// in a filter that hides everything else, a near-miss reads as a wrong result.

import { foldSearchText } from '../../locale-lowercase-index'

export type BotSearchRange = { start: number; end: number }

/** Text folded for matching, with each folded unit's source span; null spans mean the same offsets. */
type FoldedBotSearchText = {
  folded: string
  starts: readonly number[] | null
  ends: readonly number[] | null
}

// ASCII including whitespace folds by plain lowercasing with no change in length.
const PLAIN_ASCII = /^[\r\n\t -~]*$/
const COMBINING_MARK = /\p{M}/u
// Marks people leave out or swap: accents, Arabic and Hebrew points, Devanagari nasal signs (माँ, मां).
// An Indic or Thai vowel sign is \p{M} too, but it spells the word: मेल is mail, माल is goods.
const OPTIONAL_MARKS =
  /(?=[\p{Diacritic}\p{Script=Inherited}\p{Script=Arabic}\p{Script=Hebrew}\u0901\u0902])\p{M}/gu
const STARTS_KANA = /^[\p{Script=Hiragana}\p{Script=Katakana}]/u
const HALFWIDTH_KANA_BASE = /[\uff66-\uff9d]/u
// On kana the voicing marks spell the word: バス is bus, パス is pass.
const OPTIONAL_KANA_MARKS = new RegExp(String.raw`(?![\u3099\u309a])${OPTIONAL_MARKS.source}`, 'gu')
// The lookahead skips ranges without marks, only to save time: \p{M} is slow to test on every letter.
const MARKS =
  /(?![\0-\u02ff\u0370-\u0482\u048a-\u0590\u0904-\u0939\u1100-\u11ff\u3041-\u3096\u309b-\u9fff])\p{M}/gu
// Unspaced scripts can start a match anywhere and break adjacent words, as in 代码Review.
// Escaped long-vowel and half-width voicing marks: the orcad bundle must stay ASCII.
const UNSPACED = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u30fc\uff70\uff9e\uff9f\u3099\u309a]`
const STARTS_UNSPACED = new RegExp(`^${UNSPACED}`, 'u')
// ASCII first: it needs no slow Unicode class.
const WORD = new RegExp(String.raw`(?:[a-z0-9]|(?!${UNSPACED})[\p{L}\p{M}\p{N}])+`, 'gu')
const ASCII_WORD = /[a-z0-9]+/g
const WHITESPACE = /\s+/u

export function startsUnspacedBotSearchWord(text: string): boolean {
  return STARTS_UNSPACED.test(text)
}

// At most one entry per UTF-16 unit.
const foldedUnits = new Map<string, string>()

function foldUnit(unit: string): string {
  let folded = foldedUnits.get(unit)
  if (folded === undefined) {
    folded = foldCluster(unit)
    foldedUnits.set(unit, folded)
  }
  return folded
}

function foldCluster(cluster: string): string {
  // Per code point, so no letter's case depends on its neighbours; final sigma folds as sigma.
  const decomposed = cluster.normalize('NFD')
  const kana = STARTS_KANA.test(decomposed)
  const stripped = decomposed.replace(kana ? OPTIONAL_KANA_MARKS : OPTIONAL_MARKS, '')
  // Kana is recomposed so ハ cannot match inside バ; Hangul stays decomposed.
  const joined = kana ? stripped.normalize('NFC') : stripped
  return joined.toLowerCase().replaceAll('ς', 'σ')
}

/** Folds case and accents one character (with its combining marks) at a time, keeping where each came from. */
export function foldBotSearchText(text: string): FoldedBotSearchText {
  if (PLAIN_ASCII.test(text)) {
    return { folded: text.toLowerCase(), starts: null, ends: null }
  }
  let folded = ''
  const starts: number[] = []
  const ends: number[] = []
  let index = 0
  while (index < text.length) {
    const codePoint = text.codePointAt(index)!
    let end = index + (codePoint > 0xffff ? 2 : 1)
    while (end < text.length) {
      const next = text.codePointAt(end)!
      if (next < 0x300 || !COMBINING_MARK.test(String.fromCodePoint(next))) {
        break
      }
      end += next > 0xffff ? 2 : 1
    }
    const cluster = text.slice(index, end)
    const chunk = cluster.length === 1 ? foldUnit(cluster) : foldCluster(cluster)
    for (let unit = 0; unit < chunk.length; unit += 1) {
      starts.push(index)
      ends.push(end)
    }
    folded += chunk
    index = end
  }
  return { folded, starts, ends }
}

function sourceRange(text: FoldedBotSearchText, start: number, end: number): BotSearchRange {
  if (!text.starts || !text.ends) {
    return { start, end }
  }
  return { start: text.starts[start]!, end: text.ends[end - 1]! }
}

// Voicing marks that remain separate after folding still belong to their kana.
function endsBeforeKanaMark(folded: string, end: number): boolean {
  const next = folded[end]
  return (
    next === '\u3099' ||
    next === '\u309a' ||
    ((next === '\uff9e' || next === '\uff9f') && HALFWIDTH_KANA_BASE.test(folded[end - 1] ?? ''))
  )
}

function indexOfWhole(folded: string, part: string): number {
  let at = folded.indexOf(part)
  while (at !== -1 && endsBeforeKanaMark(folded, at + part.length)) {
    at = folded.indexOf(part, at + 1)
  }
  return at
}

/** A query folded once per keystroke: the whole phrase and its words. */
export type BotSearchQuery = { phrase: string; tokens: { token: string; unspaced: boolean }[] }

/** Null for a query with nothing to match. */
export function parseBotSearchQuery(query: string): BotSearchQuery | null {
  const phrase = foldBotSearchText(query.trim()).folded
  if (!phrase) {
    return null
  }
  const tokens = phrase
    .split(WHITESPACE)
    .filter(Boolean)
    .map((token) => ({
      token,
      unspaced: startsUnspacedBotSearchWord(token)
    }))
  return { phrase, tokens }
}

export type IndexedText = FoldedBotSearchText & { wordStarts: number[] }

export function indexText(text: string): IndexedText {
  const folded = foldBotSearchText(text)
  const wordStarts: number[] = []
  const pattern = folded.starts ? WORD : ASCII_WORD
  for (let match = pattern.exec(folded.folded); match; match = pattern.exec(folded.folded)) {
    wordStarts.push(match.index)
  }
  return { ...folded, wordStarts }
}

type FoldedWords = Pick<IndexedText, 'folded' | 'wordStarts'>

/** Where `query` matches, in the folded text's offsets. */
function matchFoldedWords(text: FoldedWords, query: BotSearchQuery): BotSearchRange[] | null {
  const at = indexOfWhole(text.folded, query.phrase)
  if (at !== -1) {
    return [{ start: at, end: at + query.phrase.length }]
  }
  if (query.tokens.length < 2) {
    return null
  }
  // Every word of the query starts a word of the text, in any order: "rev eng" finds "Eng - Reviewer".
  const ranges: BotSearchRange[] = []
  for (const { token, unspaced } of query.tokens) {
    const start = unspaced
      ? indexOfWhole(text.folded, token)
      : text.wordStarts.find(
          (wordStart) =>
            text.folded.startsWith(token, wordStart) &&
            !endsBeforeKanaMark(text.folded, wordStart + token.length)
        )
    if (start === undefined || start < 0) {
      return null
    }
    ranges.push({ start, end: start + token.length })
  }
  return ranges
}

export function matchIndexed(text: IndexedText, query: BotSearchQuery): BotSearchRange[] | null {
  const ranges = matchFoldedWords(text, query)
  return (
    ranges && mergeBotSearchRanges(ranges.map(({ start, end }) => sourceRange(text, start, end)))
  )
}

function foldWithoutMarks(text: string, phrase?: string): string {
  if (PLAIN_ASCII.test(text)) {
    return phrase ?? text.toLowerCase()
  }
  return text.normalize('NFD').replace(MARKS, '').toLowerCase().replaceAll('ς', 'σ')
}

type BotSearchFold = { phrase?: string; withoutMarks?: string; words?: FoldedWords }

/** One entry per source text in this tree, independent of the number of queries. */
export type BotSearchFolds = Map<string, BotSearchFold>

function botSearchFold(text: string, folds: BotSearchFolds): BotSearchFold {
  let fold = folds.get(text)
  if (!fold) {
    fold = {}
    folds.set(text, fold)
  }
  return fold
}

/** Rank equivalent spellings together before word matches can fill the chat result limit. */
export function botSearchPhraseMatcher(
  query: string,
  folds: BotSearchFolds
): ((text: string) => boolean) | null {
  const needle = foldSearchText(query.trim()).normalize('NFC')
  if (!needle) {
    return null
  }
  return (text) => {
    const fold = botSearchFold(text, folds)
    fold.phrase ??= PLAIN_ASCII.test(text)
      ? text.toLowerCase()
      : foldSearchText(text).normalize('NFC')
    return indexOfWhole(fold.phrase, needle) !== -1
  }
}

/** Whether `query` matches a text. Finding words is slow, so a text missing one of them skips it. */
export function botSearchTextMatcher(
  query: string,
  folds: BotSearchFolds
): (text: string) => boolean {
  const parsed = parseBotSearchQuery(query)
  if (!parsed) {
    return () => false
  }
  const needed = parsed.tokens.map(({ token }) => foldWithoutMarks(token))
  return (text) => {
    const fold = botSearchFold(text, folds)
    fold.withoutMarks ??= foldWithoutMarks(text, fold.phrase)
    const { withoutMarks } = fold
    if (!needed.every((word) => withoutMarks.includes(word))) {
      return false
    }
    if (!fold.words) {
      const { folded, wordStarts } = indexText(text)
      fold.words = { folded, wordStarts }
    }
    return matchFoldedWords(fold.words, parsed) !== null
  }
}

/** Where `query` matches `text`, in `text`'s own offsets; null when it doesn't. */
export function matchBotSearchText(text: string, query: string): BotSearchRange[] | null {
  const parsed = parseBotSearchQuery(query)
  return parsed ? matchIndexed(indexText(text), parsed) : null
}

/** Sorted, with overlapping or touching ranges joined, for marking. */
function mergeBotSearchRanges(ranges: readonly BotSearchRange[]): BotSearchRange[] {
  const sorted = [...ranges].sort((left, right) => left.start - right.start)
  const merged: BotSearchRange[] = []
  for (const range of sorted) {
    const last = merged.at(-1)
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

type SearchableEntry =
  | { kind: 'bot'; id: string; bot: { name: string; paused: boolean } }
  | { kind: 'group'; id: string; group: { name: string } }

export type BotSearchMatch<E> = {
  entry: E
  /** Marks in the name; empty when only the purpose matched. */
  nameRanges: BotSearchRange[]
  /** Set when the bot's purpose or group's member list matched but the name didn't. */
  purpose: { text: string; ranges: BotSearchRange[] } | null
}

type BotSidebarSearchResult<E> = {
  /** Name matches, then purpose-only matches, each in the list's own order. */
  matches: BotSearchMatch<E>[]
  /** Paused bots the list leaves out that match by name. */
  hiddenPausedMatches: number
}

type IndexedEntry<E> = {
  entry: E
  name: IndexedText
  purpose: { text: string; indexed: IndexedText } | null
}

/** Names are indexed once; each purpose is refreshed only when its reader supplies different text. */
export function createBotSidebarSearchIndex<E extends SearchableEntry>({
  shown,
  all,
  purposeOf
}: {
  /** The entries as the list shows them, in its order. */
  shown: readonly E[]
  /** Every entry, filters ignored, for the hidden paused bots that match. */
  all: readonly E[]
  purposeOf: (entry: E) => string | null
}): (
  query: string,
  currentPurposeOf?: (entry: E) => string | null,
  /** Set while a filter is on: it narrows every match, and lists all it accepts without a query. */
  accepts?: ((entry: E) => boolean) | null
) => BotSidebarSearchResult<E> {
  const nameOf = (entry: E): string => (entry.kind === 'bot' ? entry.bot.name : entry.group.name)
  const indexed: IndexedEntry<E>[] = shown.map((entry) => {
    return {
      entry,
      name: indexText(nameOf(entry)),
      purpose: null
    }
  })
  const shownIds = new Set(shown.map((entry) => entry.id))
  const hiddenPaused = all
    .filter((entry) => entry.kind === 'bot' && entry.bot.paused && !shownIds.has(entry.id))
    .map((entry) => ({ entry, name: indexText(nameOf(entry)) }))
  return (query, currentPurposeOf = purposeOf, accepts = null) => {
    const parsed = parseBotSearchQuery(query)
    if (!parsed) {
      return {
        matches: accepts
          ? shown.filter(accepts).map((entry) => ({ entry, nameRanges: [], purpose: null }))
          : [],
        hiddenPausedMatches: accepts ? hiddenPaused.filter(({ entry }) => accepts(entry)).length : 0
      }
    }
    const byName: BotSearchMatch<E>[] = []
    const byPurpose: BotSearchMatch<E>[] = []
    for (const item of indexed) {
      const { entry, name } = item
      if (accepts && !accepts(entry)) {
        continue
      }
      const nameRanges = matchIndexed(name, parsed)
      if (nameRanges) {
        byName.push({ entry, nameRanges, purpose: null })
        continue
      }
      const text = currentPurposeOf(entry)
      if (text !== (item.purpose?.text ?? null)) {
        item.purpose = text ? { text, indexed: indexText(text) } : null
      }
      const { purpose } = item
      const purposeRanges = purpose ? matchIndexed(purpose.indexed, parsed) : null
      if (purpose && purposeRanges) {
        byPurpose.push({
          entry,
          nameRanges: [],
          purpose: { text: purpose.text, ranges: purposeRanges }
        })
      }
    }
    return {
      matches: [...byName, ...byPurpose],
      hiddenPausedMatches: hiddenPaused.filter(
        ({ entry, name }) => (!accepts || accepts(entry)) && matchIndexed(name, parsed) !== null
      ).length
    }
  }
}

/** Text split into plain and marked parts. */
export function splitBotSearchText(
  text: string,
  ranges: readonly BotSearchRange[]
): { text: string; marked: boolean }[] {
  const parts: { text: string; marked: boolean }[] = []
  let at = 0
  for (const { start, end } of mergeBotSearchRanges(ranges)) {
    if (start > at) {
      parts.push({ text: text.slice(at, start), marked: false })
    }
    parts.push({ text: text.slice(start, end), marked: true })
    at = end
  }
  if (at < text.length) {
    parts.push({ text: text.slice(at), marked: false })
  }
  return parts
}

// How much of a purpose to keep before its first match, so a one-line snippet shows the match.
const SNIPPET_LEAD = 24

/** A purpose cut to start shortly before its first match, at a word, with "…" when cut. */
export function botPurposeSnippet(
  text: string,
  ranges: readonly BotSearchRange[]
): { text: string; ranges: BotSearchRange[] } {
  const first = ranges[0]
  if (!first || first.start <= SNIPPET_LEAD) {
    return { text, ranges: [...ranges] }
  }
  const from = first.start - SNIPPET_LEAD
  const space = text.indexOf(' ', from)
  let cut = space !== -1 && space < first.start ? space + 1 : from
  // Never start on the second half of a surrogate pair.
  if (/[\udc00-\udfff]/.test(text[cut] ?? '')) {
    cut += 1
  }
  // The "…" takes one unit in front.
  const shift = cut - 1
  return {
    text: `…${text.slice(cut)}`,
    ranges: ranges.map(({ start, end }) => ({
      start: start - shift,
      end: end - shift
    }))
  }
}

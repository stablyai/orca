import { foldFinalSigma } from '../../file-listing/file-name-filter-tokens'
import { splitAiVaultSearchQuery } from './ai-vault-search-query-operators'

const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u
// Punctuation typed around a word ("security?", "(legal)") is not part of it; c++ and c# keep theirs.
const TERM_EDGES = /^[^\p{L}\p{N}\p{M}+#]+|[^\p{L}\p{N}\p{M}+#]+$/gu
// Scripts written without spaces between words: every position starts a word.
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

/** One session a search names because its name matches the query somewhere the index cannot see; `fit` grades that name, and older callers leave it out. */
export type AiVaultSearchNamedSession = { agent: string; sessionId: string; fit?: AiVaultTitleFit }

export const AI_VAULT_SEARCH_NAMED_SESSIONS_MAX = 512

/** The query's free-text words, folded; a title matches when it has every one at a word start. */
export function aiVaultTitleSearchTerms(query: string): string[] {
  return titleSearchTerms(splitAiVaultSearchQuery(query).terms)
}

function foldTitleText(text: string): string {
  return foldFinalSigma(text.toLowerCase())
}

function titleSearchTerms(split: readonly string[]): string[] {
  const terms = split.map((term) => foldTitleText(term.replace(TERM_EDGES, '')))
  return [...new Set(terms.filter(Boolean))]
}

/** Whether the query has words the index plans a text search for, not only operators, marks or punctuation. */
export function aiVaultSearchQueryHasWords(query: string): boolean {
  return aiVaultTitleSearchTerms(query).some((term) => /[\p{L}\p{N}\p{Co}]/u.test(term))
}

/** Whether a word index is a good lookup for the term: a spaced script, and more to look up than one letter beside symbols. "c++" and "#1" would look up only "c" and "1". */
export function aiVaultTitleTermStartsWords(term: string): boolean {
  if (UNSPACED_SCRIPT.test(term)) {
    return false
  }
  const letters = term.match(/[\p{L}\p{N}]/gu)?.length ?? 0
  return letters >= 2 || (letters === 1 && /^[\p{L}\p{N}\p{M}]+$/u.test(term))
}

/** How a title fits the query, closest highest: the whole title, its first words, or its words anywhere. */
export const AI_VAULT_TITLE_FIT = { none: 0, words: 1, start: 2, whole: 3 } as const

export type AiVaultTitleFit = (typeof AI_VAULT_TITLE_FIT)[keyof typeof AI_VAULT_TITLE_FIT]

/** A query as titles are graded against it: the terms a title must start words with, and the words in the order typed, repeats kept, so "go go" is the whole of "go go", not of "go". */
export type AiVaultTitleQuery = { terms: string[]; typed: string[] }

export function aiVaultTitleQuery(query: string): AiVaultTitleQuery {
  const split = splitAiVaultSearchQuery(query).terms
  return {
    terms: titleSearchTerms(split),
    typed: split.flatMap((term) => titleWords(foldTitleText(term)))
  }
}

/** "agecom" is the whole of "Agecom" and the start of "Agecom listing page"; "ai elem" starts "AI Elements". */
export function aiVaultTitleFit(
  title: string,
  { terms, typed }: AiVaultTitleQuery
): AiVaultTitleFit {
  if (!aiVaultTitleMatchesTerms(title, terms)) {
    return AI_VAULT_TITLE_FIT.none
  }
  const words = titleWords(foldTitleText(title))
  const last = typed.length - 1
  const starts =
    typed.length <= words.length &&
    typed.every((word, at) => (at < last ? words[at] === word : words[at]!.startsWith(word)))
  if (!starts) {
    return AI_VAULT_TITLE_FIT.words
  }
  return typed.length === words.length && words[last] === typed[last]
    ? AI_VAULT_TITLE_FIT.whole
    : AI_VAULT_TITLE_FIT.start
}

export function closerAiVaultTitleFit(
  left: AiVaultTitleFit,
  right: AiVaultTitleFit
): AiVaultTitleFit {
  return left > right ? left : right
}

function titleWords(text: string): string[] {
  return text
    .split(/\s+/u)
    .map((word) => word.replace(TERM_EDGES, ''))
    .filter(Boolean)
}

export function aiVaultTitleMatchesTerms(title: string, terms: readonly string[]): boolean {
  if (terms.length === 0) {
    return false
  }
  const folded = foldTitleText(title)
  return terms.every((term) => startsWordIn(folded, term))
}

const TERM_CHARACTER = /[\p{L}\p{N}\p{M}+#]/u
const SEPARATOR_GAP = /[\p{L}\p{N}\p{M}+#]([^\p{L}\p{N}\p{M}+#]+)(?=[\p{L}\p{N}\p{M}+#])/u

function startsWordIn(text: string, term: string): boolean {
  const first = String.fromCodePoint(term.codePointAt(0)!)
  // "ai" finds "AI Elements", not "Email".
  const anywhere = !WORD_CHARACTER.test(first) || UNSPACED_SCRIPT.test(first)
  // Indexed terms treat punctuation and whitespace alike ("fix login" ↔ "fix-login"); unindexed terms stay literal so SQL LIKE never narrows past them.
  const gapMatch = aiVaultTitleTermStartsWords(term) ? SEPARATOR_GAP.exec(term) : null
  const gap = gapMatch ? gapMatch.index + gapMatch[0].length - gapMatch[1]!.length : -1
  const head = gap === -1 ? term : term.slice(0, gap)
  const tail = gap === -1 ? '' : term.slice(gap)
  for (let at = text.indexOf(head); at !== -1; at = text.indexOf(head, at + 1)) {
    if (!anywhere && at !== 0) {
      const before = codePointBefore(text, at)
      if (WORD_CHARACTER.test(before) && !UNSPACED_SCRIPT.test(before)) {
        continue
      }
    }
    if (gap === -1 || matchesSeparatedTail(text, at + head.length, tail)) {
      return true
    }
  }
  return false
}

function codePointBefore(text: string, at: number): string {
  const unit = text.charCodeAt(at - 1)
  const paired = unit >= 0xdc00 && unit <= 0xdfff && at >= 2
  return text.slice(paired ? at - 2 : at - 1, at)
}

function termCharLength(text: string, at: number): number {
  const char = String.fromCodePoint(text.codePointAt(at)!)
  return TERM_CHARACTER.test(char) ? char.length : 0
}

function matchesSeparatedTail(text: string, pos: number, tail: string): boolean {
  let at = 0
  while (at < tail.length) {
    const length = termCharLength(tail, at)
    if (length === 0) {
      let end = at + 1
      while (end < tail.length && termCharLength(tail, end) === 0) {
        end += 1
      }
      if (end === tail.length) {
        return text.startsWith(tail.slice(at), pos)
      }
      if (pos >= text.length || termCharLength(text, pos) > 0) {
        return false
      }
      while (pos < text.length && termCharLength(text, pos) === 0) {
        pos += 1
      }
      at = end
      continue
    }
    let end = at + length
    while (end < tail.length) {
      const next = termCharLength(tail, end)
      if (next === 0) {
        break
      }
      end += next
    }
    const literal = tail.slice(at, end)
    if (!text.startsWith(literal, pos)) {
      return false
    }
    pos += literal.length
    at = end
  }
  return true
}

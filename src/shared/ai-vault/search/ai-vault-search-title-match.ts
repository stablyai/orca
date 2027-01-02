import { foldFinalSigma } from '../../file-listing/file-name-filter-tokens'
import { splitAiVaultSearchQuery } from './ai-vault-search-query-operators'

const WORD_CHARACTER = /[\p{L}\p{N}\p{M}]/u
// Punctuation typed around a word ("security?", "(legal)") is not part of it; c++ and c# keep theirs.
const TERM_EDGES = /^[^\p{L}\p{N}\p{M}+#]+|[^\p{L}\p{N}\p{M}+#]+$/gu
const SEPARATORS = /[^\p{L}\p{N}\p{M}+#]+/u
const ALL_SEPARATORS = new RegExp(SEPARATORS, 'gu')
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
  return text.split(SEPARATORS).filter(Boolean)
}

export function aiVaultTitleMatchesTerms(title: string, terms: readonly string[]): boolean {
  if (terms.length === 0) {
    return false
  }
  const folded = foldTitleText(title)
  return terms.every((term) => startsWordIn(folded, term))
}

function startsWordIn(title: string, word: string): boolean {
  // The title index reads any punctuation as a space; terms it cannot look up stay literal, as the SQL prefilter is.
  const spaced = SEPARATORS.test(word) && aiVaultTitleTermStartsWords(word)
  const text = spaced ? title.replace(ALL_SEPARATORS, ' ') : title
  const term = spaced ? word.replace(ALL_SEPARATORS, ' ') : word
  const first = String.fromCodePoint(term.codePointAt(0)!)
  // "ai" finds "AI Elements", not "Email".
  const anywhere = !WORD_CHARACTER.test(first) || UNSPACED_SCRIPT.test(first)
  for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + 1)) {
    if (anywhere || at === 0) {
      return true
    }
    const before = codePointBefore(text, at)
    if (
      !WORD_CHARACTER.test(before) ||
      UNSPACED_SCRIPT.test(before) ||
      before === 'ー' ||
      before === 'ｰ'
    ) {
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

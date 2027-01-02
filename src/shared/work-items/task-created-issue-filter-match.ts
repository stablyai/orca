import type { GitHubWorkItem } from '../github/work-items/work-item-types'
import { parseTaskQuery } from './task-query'
import { tokenizeTaskSearchQuery } from './search-query-tokens'

// Exported for the Tasks creation hook: it surfaces the reason codes in its decision log.
export type TaskCreatedIssueFilterMatchReason =
  | 'created-insert'
  | 'created-skip-filter-mismatch'
  | 'created-skip-unknown-qualifier'

// Exported for the Tasks creation hook's insert/skip decision.
export type TaskCreatedIssueFilterMatch = {
  match: boolean
  reason: TaskCreatedIssueFilterMatchReason
}

// Exported for the Tasks creation hook, which supplies the dialog's captured fields.
export type TaskCreatedIssueFilterMatchInput = {
  /** The applied Tasks search text, qualifiers included. */
  query: string
  /**
   * The login GitHub search resolves `@me` and authorship through for the created row: the
   * repo's bound account when one is known, else the desktop viewer. Null (unreachable
   * runtime/SSH target, or no viewer read yet) declines every identity-dependent filter.
   */
  identityLogin: string | null
  state: GitHubWorkItem['state']
  title: string
  body: string
  labels: readonly string[]
  assigneeLogins: readonly string[]
}

// Why: GitHub's own syntax decides a search hit, and only these forms can be evaluated
// for a brand-new issue with certainty. Anything else degrades to no-insert, which is
// the old behavior — a missing row beats a row the current filter would exclude.
const COLON_LIKE = /\S:/
const OPERATOR_TOKEN = new Set(['AND', 'OR', 'NOT'])

function resolveAtMe(value: string, identityLogin: string | null): string | null {
  if (value !== '@me') {
    return value.toLowerCase()
  }
  return identityLogin === null ? null : identityLogin.toLowerCase()
}

function hasCommaList(values: readonly string[]): boolean {
  return values.some((value) => value.includes(','))
}

/** Free text must appear in the title or body, so each bare word is checked there. */
function matchFreeText(input: TaskCreatedIssueFilterMatchInput): TaskCreatedIssueFilterMatch {
  const tokens = tokenizeTaskSearchQuery(input.query.trim())
  for (const { value, raw, grouped } of tokens) {
    if (grouped || raw.startsWith('"') || raw.startsWith("'") || OPERATOR_TOKEN.has(value)) {
      return { match: false, reason: 'created-skip-unknown-qualifier' }
    }
  }
  const parsed = parseTaskQuery(input.query)
  // Why word sets, not substrings: GitHub tokenizes free text per word, so "login" must not
  // match a row whose only hit is the substring inside "relogin".
  const words = new Set(
    `${input.title}\n${input.body}`
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
  )
  for (const token of parsed.freeText.split(/\s+/).filter(Boolean)) {
    // Unknown qualifiers, negations, and phrase quotes survive in freeText verbatim.
    if (COLON_LIKE.test(token) || token.startsWith('-') || /[()"]/.test(token)) {
      return { match: false, reason: 'created-skip-unknown-qualifier' }
    }
    if (!words.has(token.toLowerCase())) {
      return { match: false, reason: 'created-skip-filter-mismatch' }
    }
  }
  return { match: true, reason: 'created-insert' }
}

export function taskCreatedIssueMatchesFilter(
  input: TaskCreatedIssueFilterMatchInput
): TaskCreatedIssueFilterMatch {
  const parsed = parseTaskQuery(input.query)
  // A created issue is never a PR, merged or a draft, and the identity account authored it.
  if (parsed.scope === 'pr' || parsed.draft) {
    return { match: false, reason: 'created-skip-filter-mismatch' }
  }
  if (parsed.state === 'closed' || parsed.state === 'merged') {
    return { match: false, reason: 'created-skip-filter-mismatch' }
  }
  if (parsed.state === 'open' && input.state !== 'open') {
    return { match: false, reason: 'created-skip-filter-mismatch' }
  }
  if (parsed.reviewRequested !== null || parsed.reviewedBy !== null) {
    return { match: false, reason: 'created-skip-filter-mismatch' }
  }
  if (hasCommaList(parsed.authors) || hasCommaList([parsed.assignee ?? ''])) {
    return { match: false, reason: 'created-skip-unknown-qualifier' }
  }
  if (parsed.authors.length > 0) {
    // The creator is the identity login, so any listed author (GitHub ORs repeated
    // qualifiers) must be it; without a known identity the comparison is impossible.
    if (input.identityLogin === null) {
      return { match: false, reason: 'created-skip-unknown-qualifier' }
    }
    const identity = input.identityLogin.toLowerCase()
    const anyMatches = parsed.authors.some((value) => resolveAtMe(value, identity) === identity)
    if (!anyMatches) {
      return { match: false, reason: 'created-skip-filter-mismatch' }
    }
  }
  if (parsed.assignee !== null) {
    // Search resolves @me through the creating account too: the same identity login.
    const target = resolveAtMe(parsed.assignee, input.identityLogin)
    if (target === null) {
      return { match: false, reason: 'created-skip-unknown-qualifier' }
    }
    const assigned = input.assigneeLogins.some((login) => login.toLowerCase() === target)
    if (!assigned) {
      return { match: false, reason: 'created-skip-filter-mismatch' }
    }
  }
  if (hasCommaList(parsed.labels)) {
    return { match: false, reason: 'created-skip-unknown-qualifier' }
  }
  if (parsed.labels.length > 0) {
    const createdLabels = new Set(input.labels.map((label) => label.toLowerCase()))
    // Requiring every listed label keeps the insert safe under either AND or OR semantics.
    if (!parsed.labels.every((label) => createdLabels.has(label.toLowerCase()))) {
      return { match: false, reason: 'created-skip-filter-mismatch' }
    }
  }
  return matchFreeText(input)
}

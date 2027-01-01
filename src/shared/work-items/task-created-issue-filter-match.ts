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
  /** The viewer's GitHub login, or null before the first read lands. */
  viewerLogin: string | null
  /**
   * False when the creating account is not provably the desktop viewer (SSH/runtime host or
   * GHE source context — the same condition that makes @me soft-hide skip). Author identity
   * and viewer-resolved `@me` then cannot be evaluated locally, so those filters decline.
   */
  creatorIsViewer?: boolean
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

function resolveAtMe(value: string, viewerLogin: string | null): string | null {
  if (value !== '@me') {
    return value.toLowerCase()
  }
  return viewerLogin === null ? null : viewerLogin.toLowerCase()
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
  // A new issue is an open, unmerged, non-draft issue authored by the viewer.
  if (parsed.scope === 'pr' || parsed.draft) {
    return { match: false, reason: 'created-skip-filter-mismatch' }
  }
  if (parsed.state === 'closed' || parsed.state === 'merged') {
    return { match: false, reason: 'created-skip-filter-mismatch' }
  }
  if (parsed.reviewRequested !== null || parsed.reviewedBy !== null) {
    return { match: false, reason: 'created-skip-filter-mismatch' }
  }
  if (hasCommaList(parsed.authors) || hasCommaList([parsed.assignee ?? ''])) {
    return { match: false, reason: 'created-skip-unknown-qualifier' }
  }
  if (parsed.authors.length > 0) {
    // The creator is the viewer, so any listed author (GitHub ORs repeated qualifiers) must be the viewer.
    // Under a foreign identity (SSH/runtime/GHE) the creator login is simply unknown here.
    if (input.viewerLogin === null || input.creatorIsViewer === false) {
      return { match: false, reason: 'created-skip-unknown-qualifier' }
    }
    const viewer = input.viewerLogin.toLowerCase()
    const anyMatches = parsed.authors.some((value) => resolveAtMe(value, viewer) === viewer)
    if (!anyMatches) {
      return { match: false, reason: 'created-skip-filter-mismatch' }
    }
  }
  if (parsed.assignee !== null) {
    if (parsed.assignee.toLowerCase() === '@me' && input.creatorIsViewer === false) {
      // GitHub resolves @me by the search host's account, which the local viewer does not name.
      return { match: false, reason: 'created-skip-unknown-qualifier' }
    }
    const target = resolveAtMe(parsed.assignee, input.viewerLogin)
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

import {
  collectCompactWorkspaceWords,
  foldWorkspaceNameWhitespaceToHyphen
} from './workspace-name-text-scanner'
import { foldLatinAccents } from '../../text/latin-accent-folding'
import { escapeRegex } from '../../text/regex-escaping'
import type { JiraIssueKeyCasing } from '../../ui-chrome/ui-chrome-types'
import { JIRA_ISSUE_KEY_PATTERN } from '../../jira/jira-issue-url'

function normalizeApostrophes(input: string): string {
  return input.replace(/[\u2018\u2019]/g, "'")
}

// Keep contractions/possessives from creating stray t/s words or branch segments.
export function removeIntraWordApostrophes(input: string): string {
  return normalizeApostrophes(input).replace(/([\p{L}\p{N}])'(?=[\p{L}\p{N}])/gu, '$1')
}

function stripDanglingDisplayApostrophes(input: string): string {
  return normalizeApostrophes(input)
    .replace(/(^|[^\p{L}\p{N}])'(?=[\p{L}\p{N}])/gu, '$1')
    .replace(/([\p{L}\p{N}])'(?=$|[^\p{L}\p{N}])/gu, '$1')
}

const WORKSPACE_SLUG_MAX_LENGTH = 48

function normalizeWorkspaceSlug(input: string): string {
  const normalized = removeIntraWordApostrophes(foldLatinAccents(input))
    .trim()
    .toLowerCase()
    .replace(/[\\/]+/g, '-')
  return (
    foldWorkspaceNameWhitespaceToHyphen(normalized)
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/-+/g, '-')
      // Match main’s sanitizer: git check-ref-format rejects repeated dots.
      .replace(/\.{2,}/g, '.')
      .replace(/^[.-]+|[.-]+$/g, '')
  )
}

export function slugifyForWorkspaceName(input: string): string {
  return normalizeWorkspaceSlug(input)
    .slice(0, WORKSPACE_SLUG_MAX_LENGTH)
    .replace(/[-._]+$/g, '')
}

type LinkedWorkItemTitle = {
  title: string
  number?: number
  type?: WorkspaceIntentWorkItem['type']
}

export function getLinkedWorkItemSuggestedName(item: LinkedWorkItemTitle): string {
  const subject = getLinkedWorkItemTitleSubject(item)
  const seed = slugifyForWorkspaceName(subject)
  return !seed && subject !== item.title ? slugifyForWorkspaceName(item.title) : seed
}

export type WorkspaceIntentWorkItem = {
  type: 'issue' | 'pr' | 'mr'
  number: number
  title: string
  provider?: 'github' | 'gitlab' | 'linear' | 'jira'
  linearIdentifier?: string
  jiraIdentifier?: string
}

export type WorkspaceIntentName = {
  displayName: string
  seedName: string
}

export type WorkspaceSeedNameOptions = {
  jiraIssueKeyCasing?: JiraIssueKeyCasing
  jiraIssueTitleMaxLength?: number
}

export const JIRA_TITLE_MAX_LENGTH = 48

export function resolveJiraTitleMaxLength(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= JIRA_TITLE_MAX_LENGTH
    ? value
    : undefined
}

export function stripLeadingJiraKey(title: string, key: string): string {
  return title
    .trim()
    .replace(new RegExp(`^(?:${escapeRegex(key)}(?=$|[\\s:-])\\s*[:-]?\\s*)+`, 'i'), '')
}

export function truncateJiraTitleSlug(slug: string, maxLength: number): string {
  return slug.length <= maxLength
    ? slug
    : slug.slice(0, Math.max(0, slug.lastIndexOf('-', maxLength)))
}

// Restore casing only for the leading Jira key in generated seeds.
export function applyJiraIssueKeyCasing(
  seedName: string,
  jiraIdentifier: string | undefined,
  casing: JiraIssueKeyCasing | undefined
): string {
  const key = jiraIdentifier?.trim().toUpperCase()
  if (casing !== 'preserve' || !key || !JIRA_ISSUE_KEY_PATTERN.test(key)) {
    return seedName
  }
  // Slugification preserves key characters, so restoring leading-key casing is lossless.
  const lowerKey = key.toLowerCase()
  return seedName === lowerKey || seedName.startsWith(`${lowerKey}-`)
    ? `${key}${seedName.slice(key.length)}`
    : seedName
}

const WORK_ITEM_REFERENCE_KEYWORDS = '(?:issue|pr|pull request|mr|merge request)'
const LEADING_WORK_ITEM_REFERENCE = new RegExp(
  `^${WORK_ITEM_REFERENCE_KEYWORDS}\\s*[#!]?\\d+\\s*[:-]\\s*`,
  'i'
)

function getLinkedWorkItemTitleSubject(item: LinkedWorkItemTitle): string {
  const title = item.title
    .trim()
    .replace(LEADING_WORK_ITEM_REFERENCE, '')
    .replace(/^#\d+\s*[:-]\s*/, '')
  // GitLab merge requests use !N, so #N can refer to a separate issue.
  const ownReference = item.number && item.type !== 'mr' ? `#${item.number}` : null
  const ownParenthesized = item.number ? `(${item.number})` : null
  const subject = title.replace(/\([#!]?\d+\)|(?<!\S)#\d+(?!\S)/g, (reference) =>
    /^\([#!]/.test(reference) || reference === ownReference || reference === ownParenthesized
      ? ''
      : reference
  )
  return subject === title ? title : subject.replace(/\s+/g, ' ').trim()
}

// Hyphenated generated seeds such as issue-123-fix-title do not express a new fix request.
const ACTION_LABELS: [RegExp, string][] = [
  [/(?:^|[^a-z0-9_-])(?:fix(?:e[sd])?|resolve|repair)(?:$|[^a-z0-9_-])/i, 'Fix'],
  [/(?:^|[^a-z0-9_-])(?:debug|diagnose)(?:$|[^a-z0-9_-])/i, 'Debug'],
  [/(?:^|[^a-z0-9_-])(?:review|look\s+over|inspect|check|safe|safety)(?:$|[^a-z0-9_-])/i, 'Review'],
  [/(?:^|[^a-z0-9_-])(?:implement|build|ship)(?:$|[^a-z0-9_-])/i, 'Implement'],
  [/(?:^|[^a-z0-9_-])(?:investigate|understand|triage)(?:$|[^a-z0-9_-])/i, 'Investigate'],
  [/(?:^|[^a-z0-9_-])(?:add|create)(?:$|[^a-z0-9_-])/i, 'Add'],
  [/(?:^|[^a-z0-9_-])(?:update|change)(?:$|[^a-z0-9_-])/i, 'Update'],
  [/(?:^|[^a-z0-9_-])(?:refactor|simplify)(?:$|[^a-z0-9_-])/i, 'Refactor'],
  [/(?:^|[^a-z0-9_-])(?:test|verify|validate)(?:$|[^a-z0-9_-])/i, 'Test']
]

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'for',
  'from',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'the',
  'this',
  'to',
  'with'
])

function detectIntentAction(sourceText: string): string | null {
  for (const [pattern, label] of ACTION_LABELS) {
    if (pattern.test(sourceText)) {
      return label
    }
  }
  return null
}

function titleCaseWord(word: string): string {
  const normalized = normalizeApostrophes(word)
  if (/^[A-Z]{2,}\d*$/.test(normalized) || /^[A-Z]+-\d+$/i.test(normalized)) {
    return normalized.toUpperCase()
  }
  // GitHub, macOS, PRs: a capital after the first character is the word's own spelling; keep it.
  if (/.\p{Lu}/u.test(normalized) && /\p{Ll}/u.test(normalized)) {
    return normalized
  }
  const acronymPossessive = normalized.match(/^([A-Z]{2,}\d*)'([sS])$/)
  if (acronymPossessive) {
    return `${acronymPossessive[1].toUpperCase()}'s`
  }
  const lower = normalized.toLowerCase()
  const apostropheParts = lower.split("'")
  if (apostropheParts.length === 2 && apostropheParts[0].length === 1 && apostropheParts[1]) {
    return `${apostropheParts[0].toUpperCase()}'${apostropheParts[1]}`
  }
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

function compactWords(input: string, maxWords = 4): string {
  // Bound word collection for names derived from pasted prompts or URLs.
  const words = collectCompactWorkspaceWords(
    stripDanglingDisplayApostrophes(input),
    maxWords,
    STOP_WORDS
  )
  return words.map(titleCaseWord).join(' ')
}

function compactWorkItemTitle(title: string, item: WorkspaceIntentWorkItem): string {
  const identifier = item.linearIdentifier ?? item.jiraIdentifier
  let subject =
    title
      .trim()
      .replace(LEADING_WORK_ITEM_REFERENCE, '')
      .replace(/\([#!]\d+\)/g, '')
      // Why: URL, time, host:port, double-colon and full-width punctuation belong to the subject, not a label prefix.
      .replace(
        /^(?![^:\uff1a]{0,31}(?:[\d\uff10-\uff19]|\blocalhost|\.[a-z][\w-]*)[:\uff1a][\d\uff10-\uff19])[^:\uff1a]{1,32}[:\uff1a](?!:|\uff1a|\/\/)\s*/i,
        ''
      )
      .trim() || title
  if (item.number > 0) {
    // Only references to this item are redundant; bare numbers are title content (Node 18.2, 2 users).
    const ownNumber = `${item.number}(?!\\w|[.,]\\d)`
    const ownReference = new RegExp(
      [
        `^${ownNumber}\\s*[:-]\\s+`,
        `(?<![\\w-])${WORK_ITEM_REFERENCE_KEYWORDS}[\\s-]*[#!]?${ownNumber}[\\s.:,-]*`,
        `\\[[#!]?${ownNumber}\\]`,
        `\\(${ownNumber}\\)`,
        `(?:[#!]|(?<![\\w-])gh-)${ownNumber}`
      ].join('|'),
      'gi'
    )
    subject = subject.replace(ownReference, '').trim()
  }
  if (identifier) {
    subject = subject
      .replace(
        new RegExp(`(?<![\\w-])${escapeRegex(identifier)}(?![\\w-])\\s*[:-]?\\s*`, 'gi'),
        ' '
      )
      .trim()
  }
  return compactWords(subject, 3)
}

function workItemIdentity(item: WorkspaceIntentWorkItem): string {
  if (item.linearIdentifier) {
    return item.linearIdentifier.toUpperCase()
  }
  if (item.jiraIdentifier) {
    return item.jiraIdentifier.toUpperCase()
  }
  if (item.type === 'pr') {
    return `PR ${item.number}`
  }
  if (item.type === 'mr') {
    return `MR ${item.number}`
  }
  return `Issue ${item.number}`
}

const LEADING_TITLE_LABELS =
  /^(?:(?:\[[^\]]*\]|【[^】]*】|[\w-]+(?:\([^)]*\))?!?(?=[:：]))[:：]?\s*)+/

function hasNonLatinLetters(text: string): boolean {
  return Array.from(text).some(
    (character) => /\p{L}/u.test(character) && !/\p{Script=Latin}/u.test(character)
  )
}

function needsIssueIdentity(subject: string, seedName: string): boolean {
  // A label and one Latin word (`[Bug]: Ошибка API` -> bug-api) can't tell two issues apart.
  const unlabeled = subject.replace(LEADING_TITLE_LABELS, '')
  if (!/[a-z]/i.test(foldLatinAccents(unlabeled)) && /\p{L}/u.test(unlabeled)) {
    return true
  }
  if (!seedName.includes('-')) {
    return hasNonLatinLetters(subject)
  }
  return (
    unlabeled !== subject &&
    hasNonLatinLetters(unlabeled) &&
    !slugifyForWorkspaceName(unlabeled).includes('-')
  )
}

export function getLinkedWorkItemWorkspaceName(
  item: WorkspaceIntentWorkItem,
  options: WorkspaceSeedNameOptions = {}
): WorkspaceIntentName {
  const identifier = item.linearIdentifier ?? item.jiraIdentifier
  let subject = getLinkedWorkItemTitleSubject(item) || item.title.trim()
  if (identifier) {
    subject = subject
      .replace(new RegExp(`^${escapeRegex(identifier)}\\s*[:-]?\\s*`, 'i'), '')
      .trim()
  }
  const identity = workItemIdentity(item)
  const displayName = [identifier, subject].filter(Boolean).join(' ') || identity
  const jiraIdentifier =
    item.provider === 'jira' || (!item.provider && !item.linearIdentifier)
      ? item.jiraIdentifier
      : undefined
  const jiraKey = jiraIdentifier?.trim()
  const maxTitleLength = resolveJiraTitleMaxLength(options.jiraIssueTitleMaxLength)
  let slug: string
  if (maxTitleLength !== undefined && jiraKey && JIRA_ISSUE_KEY_PATTERN.test(jiraKey)) {
    const jiraSubject = stripLeadingJiraKey(
      getLinkedWorkItemTitleSubject(item) || item.title,
      jiraKey
    )
    const titleBudget = Math.max(
      0,
      Math.min(maxTitleLength, WORKSPACE_SLUG_MAX_LENGTH - jiraKey.length - 1)
    )
    const titleSlug = normalizeWorkspaceSlug(jiraSubject).replace(/[-._]+$/g, '')
    const suffix = truncateJiraTitleSlug(titleSlug, titleBudget)
      .replace(/[-._]+$/g, '')
      .replace(/-?\.lock$/, '-lock')
    slug = [jiraKey.toLowerCase(), suffix].filter(Boolean).join('-')
  } else {
    slug = slugifyForWorkspaceName(displayName)
  }
  const seedName = applyJiraIssueKeyCasing(slug, jiraIdentifier, options.jiraIssueKeyCasing)
  // Non-ASCII titles whose letters all drop out of the slug fall back to the item identity.
  const lostLetters = !/[a-z]/i.test(seedName) && /\p{L}/u.test(displayName)
  if (!seedName || lostLetters) {
    return { displayName, seedName: slugifyForWorkspaceName(identity) }
  }
  return {
    displayName,
    seedName:
      !identifier && needsIssueIdentity(subject, seedName)
        ? slugifyForWorkspaceName(`${identity} ${seedName}`)
        : seedName
  }
}

function defaultActionForWorkItem(item: WorkspaceIntentWorkItem): string | null {
  return item.type === 'pr' || item.type === 'mr' ? 'Review' : null
}

/** Derive display label and branch-safe seed from one first-create intent so folder, branch and sidebar names agree. */
export function getWorkspaceIntentName(args: {
  sourceText?: string
  workItem?: WorkspaceIntentWorkItem | null
  fallbackName?: string
}): WorkspaceIntentName | null {
  const sourceText = args.sourceText?.trim() ?? ''
  const item = args.workItem ?? null
  let displayName = ''

  if (item) {
    const action = detectIntentAction(sourceText) ?? defaultActionForWorkItem(item)
    const identity = workItemIdentity(item)
    if (action) {
      displayName = `${action} ${identity}`
    } else {
      const subject = compactWorkItemTitle(item.title, item)
      displayName = [identity, subject].filter(Boolean).join(' ')
    }
  } else if (sourceText) {
    const compact = compactWords(sourceText, 5)
    displayName = compact
  }

  if (!displayName && args.fallbackName?.trim()) {
    displayName = args.fallbackName.trim()
  }
  if (!displayName) {
    return null
  }

  const seedName = slugifyForWorkspaceName(displayName)
  if (!seedName) {
    return null
  }
  return { displayName, seedName }
}

export function getLinearIssueWorkspaceName(issue: { identifier: string; title: string }): string {
  const key = slugifyForWorkspaceName(issue.identifier)
  const titleSlug = getLinkedWorkItemSuggestedName(issue)
  if (!key) {
    return titleSlug
  }
  let dedupedTitleSlug = titleSlug
  if (titleSlug === key) {
    dedupedTitleSlug = ''
  } else if (titleSlug.startsWith(`${key}-`)) {
    dedupedTitleSlug = titleSlug.slice(key.length + 1)
  }
  return slugifyForWorkspaceName([key, dedupedTitleSlug].filter(Boolean).join('-'))
}

export function resolveWorkspaceCreateName(args: {
  draft: string | undefined
  fallback: string
}): string {
  return args.draft?.trim() || args.fallback
}

import {
  hasQuoteOpeningApostrophe,
  quoteSearchValue,
  tokenizeTaskSearchQuery,
  type SearchQueryToken
} from './search-query-tokens'

export type ParsedTaskQuery = {
  scope: 'all' | 'issue' | 'pr'
  state: 'open' | 'closed' | 'all' | 'merged' | null
  draft: boolean
  assignee: string | null
  authors: string[]
  reviewRequested: string | null
  reviewedBy: string | null
  labels: string[]
  freeText: string
}

// GitHub accepts type:issue / type:pr as aliases for the is: scope qualifiers.
const TASK_SCOPE_QUALIFIERS = new Map<string, 'issue' | 'pr'>([
  ['is:issue', 'issue'],
  ['type:issue', 'issue'],
  ['is:pr', 'pr'],
  ['is:pull-request', 'pr'],
  ['type:pr', 'pr']
])

const isTaskScopeToken = ({ value, raw }: SearchQueryToken): boolean =>
  !/^["']/.test(raw) && TASK_SCOPE_QUALIFIERS.has(value.toLowerCase())

// GitHub reads these filters verbatim, but only pull requests can match them.
const PR_ONLY_FILTER =
  /^(?:draft:(?:true|false)|is:unmerged|linked:issue|status:(?:pending|success|failure)|review:(?:none|required|approved|changes_requested)|(?:base|head|merged|review-involves|user-review-requested|team-review-requested(?:-user)?):\S+)$/

// `linked:pr` finds issues a pull request closes; `reason:` is why an issue was closed. Only issues can match them.
const ISSUE_ONLY_FILTER = /^(?:linked:pr|reason:(?:completed|"?not planned"?))$/

const QUOTED_LABEL_LIST = /^-?label:(?:(?:"(?:\\.|[^"\\])*"|(?!')[^\s",]+)(?:,|$)){2,}$/i

/** `label:"help wanted",bug` matches either label; quoting the whole list would name one that doesn't exist.
 * A list without spaces is never re-quoted, so it stays a normal label filter. */
const isQuotedLabelList = (raw: string): boolean => /\s/.test(raw) && QUOTED_LABEL_LIST.test(raw)

export function hasExplicitTaskScope(rawQuery: string): boolean {
  return tokenizeTaskSearchQuery(rawQuery).some(isTaskScopeToken)
}

/** Replaces unquoted top-level type qualifiers with one for `scope`; other tokens keep their raw text. */
export function withTaskScope(rawQuery: string, scope: 'issue' | 'pr'): string {
  const kept = tokenizeTaskSearchQuery(rawQuery).filter((token) => !isTaskScopeToken(token))
  return [`is:${scope}`, ...kept.map(({ raw }) => raw)].join(' ')
}

export function parseTaskQuery(rawQuery: string): ParsedTaskQuery {
  const query: ParsedTaskQuery = {
    scope: 'all',
    state: null,
    draft: false,
    assignee: null,
    authors: [],
    reviewRequested: null,
    reviewedBy: null,
    labels: [],
    freeText: ''
  }

  const freeTextTokens: string[] = []
  let sawIssueScope = false
  let sawPRScope = false
  let sawPrOnlyFilter = false
  let sawIssueOnlyFilter = false
  for (const { value: token, raw, grouped } of tokenizeTaskSearchQuery(rawQuery.trim())) {
    if (grouped || raw.startsWith('"') || raw.startsWith("'") || isQuotedLabelList(raw)) {
      freeTextTokens.push(raw)
      continue
    }
    const normalized = token.toLowerCase()
    const scope = TASK_SCOPE_QUALIFIERS.get(normalized)
    if (scope) {
      sawIssueScope ||= scope === 'issue'
      sawPRScope ||= scope === 'pr'
      query.scope = sawIssueScope && sawPRScope ? 'all' : scope
      continue
    }
    if (normalized === 'is:open') {
      query.state = 'open'
      continue
    }
    if (normalized === 'is:closed') {
      query.state = 'closed'
      continue
    }
    if (normalized === 'is:merged') {
      query.state = 'merged'
      continue
    }
    if (normalized === 'is:draft') {
      query.scope = 'pr'
      // GitHub has closed drafts, so an explicit state wins over the open default.
      if (query.state === null) {
        query.state = 'open'
      }
      query.draft = true
      continue
    }

    const [rawKey, ...rest] = token.split(':')
    const value = rest.join(':').trim()
    const key = rawKey.toLowerCase()
    if (!value) {
      freeTextTokens.push(raw)
      continue
    }

    if (key === 'assignee') {
      query.assignee = value
      continue
    }
    if (key === 'author') {
      query.authors.push(value)
      continue
    }
    if (key === 'review-requested') {
      query.scope = 'pr'
      query.reviewRequested = value
      continue
    }
    if (key === 'reviewed-by') {
      query.scope = 'pr'
      query.reviewedBy = value
      continue
    }
    if (key === 'label') {
      query.labels.push(value)
      continue
    }
    const normalizedValue = value.toLowerCase()
    if (
      key === 'state' &&
      (normalizedValue === 'open' ||
        normalizedValue === 'closed' ||
        normalizedValue === 'merged' ||
        normalizedValue === 'all')
    ) {
      query.state = normalizedValue
      continue
    }

    sawPrOnlyFilter ||= PR_ONLY_FILTER.test(normalized)
    sawIssueOnlyFilter ||= ISSUE_ONLY_FILTER.test(normalized)
    // Preserve unknown qualifiers/exact-phrase quoting for GitHub search semantics.
    freeTextTokens.push(raw)
  }

  const hasAlternative = freeTextTokens.some((token) => token === 'OR' || token === 'NOT')
  if (query.draft) {
    query.scope = 'pr'
  } else if (
    query.state === 'merged' ||
    query.reviewRequested !== null ||
    query.reviewedBy !== null ||
    // An explicit issue scope, or an alternative or negation that can match issues, still owns the search.
    (sawPrOnlyFilter && !sawIssueScope && !hasAlternative)
  ) {
    query.scope = 'pr'
  } else if (
    sawIssueOnlyFilter &&
    query.scope === 'all' &&
    !sawIssueScope &&
    !sawPRScope &&
    !hasAlternative
  ) {
    query.scope = 'issue'
  }
  query.freeText = freeTextTokens.join(' ').trim()
  return query
}

function quoteIfNeeded(value: string): string {
  return /[\s"]/.test(value) || hasQuoteOpeningApostrophe(value) ? quoteSearchValue(value) : value
}

/** Round-trip recognized qualifiers, appending freeText last. */
export function serializeTaskQuery(q: ParsedTaskQuery): string {
  const parts: string[] = []
  if (q.scope === 'pr') {
    parts.push('is:pr')
  } else if (q.scope === 'issue') {
    parts.push('is:issue')
  }
  if (q.state === 'open') {
    parts.push('is:open')
  } else if (q.state === 'closed') {
    parts.push('is:closed')
  } else if (q.state === 'merged') {
    parts.push('is:merged')
  } else if (q.state === 'all') {
    parts.push('state:all')
  }
  if (q.draft) {
    parts.push('is:draft')
  }
  for (const author of q.authors) {
    parts.push(`author:${quoteIfNeeded(author)}`)
  }
  if (q.assignee) {
    parts.push(`assignee:${quoteIfNeeded(q.assignee)}`)
  }
  if (q.reviewRequested) {
    parts.push(`review-requested:${quoteIfNeeded(q.reviewRequested)}`)
  }
  if (q.reviewedBy) {
    parts.push(`reviewed-by:${quoteIfNeeded(q.reviewedBy)}`)
  }
  for (const label of q.labels) {
    parts.push(`label:${quoteIfNeeded(label)}`)
  }
  if (q.freeText) {
    parts.push(q.freeText)
  }
  return parts.join(' ')
}

type TaskQueryFilterKey =
  | 'authors'
  | 'assignee'
  | 'reviewRequested'
  | 'reviewedBy'
  | 'labels'
  | 'state'
  | 'draft'

/** Single-value null clears the qualifier; authors and labels replace the full array (caller manages membership). */
export function withQualifier(
  rawQuery: string,
  key: TaskQueryFilterKey,
  value: string | string[] | null
): string {
  const parsed = parseTaskQuery(rawQuery)
  switch (key) {
    case 'authors':
      parsed.authors = Array.isArray(value) ? value : []
      break
    case 'assignee':
      parsed.assignee = typeof value === 'string' ? value : null
      break
    case 'reviewRequested':
      parsed.reviewRequested = typeof value === 'string' ? value : null
      if (parsed.reviewRequested) {
        parsed.scope = 'pr'
      }
      break
    case 'reviewedBy':
      parsed.reviewedBy = typeof value === 'string' ? value : null
      if (parsed.reviewedBy) {
        parsed.scope = 'pr'
      }
      break
    case 'labels':
      parsed.labels = Array.isArray(value) ? value : []
      break
    case 'state':
      parsed.state =
        value === 'open' || value === 'closed' || value === 'merged' || value === 'all'
          ? value
          : null
      if (parsed.state === 'merged') {
        parsed.scope = 'pr'
      }
      if (parsed.state !== 'open') {
        parsed.draft = false
      }
      break
    case 'draft':
      parsed.draft = value === 'true'
      if (parsed.draft) {
        parsed.scope = 'pr'
        parsed.state = 'open'
      }
      break
  }
  return serializeTaskQuery(parsed)
}

/** Remove repo qualifiers before cross-repo IPC fan-out or every call is pinned to one repo and others appear empty.
 * Re-quote whitespace-bearing tokens to preserve phrase/label semantics. */
export function stripRepoQualifiers(rawQuery: string): string {
  const kept: string[] = []
  for (const { value: token, raw, grouped } of tokenizeTaskSearchQuery(rawQuery.trim())) {
    if (grouped) {
      kept.push(token)
      continue
    }
    // Why: parseTaskQuery reads quoted tokens as free text, so "is:closed" and "repo:x/y" must stay quoted.
    const quoted = raw.startsWith('"') || raw.startsWith("'")
    if (!quoted && /^repo:[^\s]+$/i.test(token)) {
      continue
    }
    if (token.includes('"') || isQuotedLabelList(raw)) {
      kept.push(raw)
    } else if (quoted) {
      kept.push(quoteSearchValue(token))
    } else if (/\s/.test(token)) {
      const [rawKey, ...rest] = token.split(':')
      kept.push(
        rest.length > 0 ? `${rawKey}:${quoteSearchValue(rest.join(':'))}` : quoteSearchValue(token)
      )
    } else {
      kept.push(hasQuoteOpeningApostrophe(token) ? raw : token)
    }
  }
  return kept.join(' ')
}

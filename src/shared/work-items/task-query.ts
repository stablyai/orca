export type ParsedTaskQuery = {
  scope: 'all' | 'issue' | 'pr'
  state: 'open' | 'closed' | 'all' | 'merged' | null
  draft: boolean
  assignee: string | null
  issueType: string | null
  authors: string[]
  reviewRequested: string | null
  reviewedBy: string | null
  labels: string[]
  freeText: string
}

type SearchQueryToken = {
  value: string
  raw: string
}

function tokenizeSearchQueryWithRaw(rawQuery: string): SearchQueryToken[] {
  const tokens: SearchQueryToken[] = []
  let value = ''
  let raw = ''
  let quote: '"' | "'" | null = null

  const flush = (): void => {
    if (value || raw) {
      tokens.push({ value, raw })
      value = ''
      raw = ''
    }
  }

  for (let i = 0; i < rawQuery.length; i += 1) {
    const char = rawQuery[i]
    if (/\s/.test(char) && quote === null) {
      flush()
      continue
    }
    raw += char
    // Why: an apostrophe inside a word (won't-fix, don't) is text, not an opening quote.
    const opensQuote =
      char === '"' || (char === "'" && !/[\p{L}\p{N}]/u.test(rawQuery[i - 1] ?? ''))
    if (opensQuote && quote === null) {
      quote = char
      continue
    }
    if (char === quote) {
      quote = null
      continue
    }
    value += char
  }
  flush()
  return tokens
}

export function tokenizeSearchQuery(rawQuery: string): string[] {
  return tokenizeSearchQueryWithRaw(rawQuery).map((token) => token.value)
}

// GitHub accepts type:issue / type:pr as aliases for the is: scope qualifiers.
const TASK_SCOPE_QUALIFIERS = new Map<string, 'issue' | 'pr'>([
  ['is:issue', 'issue'],
  ['type:issue', 'issue'],
  ['is:pr', 'pr'],
  ['is:pull-request', 'pr'],
  ['type:pr', 'pr']
])

export function hasExplicitTaskScope(rawQuery: string): boolean {
  return tokenizeSearchQueryWithRaw(rawQuery).some(
    ({ value, raw }) => !/^["']/.test(raw) && TASK_SCOPE_QUALIFIERS.has(value.toLowerCase())
  )
}

export function parseTaskQuery(rawQuery: string): ParsedTaskQuery {
  const query: ParsedTaskQuery = {
    scope: 'all',
    state: null,
    draft: false,
    assignee: null,
    issueType: null,
    authors: [],
    reviewRequested: null,
    reviewedBy: null,
    labels: [],
    freeText: ''
  }

  const freeTextTokens: string[] = []
  let sawIssueScope = false
  let sawPRScope = false
  for (const { value: token, raw } of tokenizeSearchQueryWithRaw(rawQuery.trim())) {
    if (raw.startsWith('"') || raw.startsWith("'")) {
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
      query.state = 'open'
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
    const listKey = key === 'author' ? 'authors' : key === 'label' ? 'labels' : null
    if (listKey) {
      query[listKey].push(value)
      continue
    }
    // Why: type:pr/issue is GitHub's legacy kind qualifier and stays free text; the filter is single-valued, so extra type: tokens are dropped rather than leaking back after Clear.
    if (key === 'type' && !/^(?:pr|issue)$/i.test(value)) {
      query.issueType ??= value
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

    // Preserve unknown qualifiers/exact-phrase quoting for GitHub search semantics.
    freeTextTokens.push(raw)
  }

  if (query.draft) {
    query.scope = 'pr'
    query.state = 'open'
  } else if (
    query.state === 'merged' ||
    query.reviewRequested !== null ||
    query.reviewedBy !== null
  ) {
    query.scope = 'pr'
  }
  query.freeText = freeTextTokens.join(' ').trim()
  return query
}

function quoteIfNeeded(value: string): string {
  // Why: the tokenizer has no escapes, so a value holding " round-trips only inside single quotes.
  if (value.includes('"') && !value.includes("'")) {
    return `'${value}'`
  }
  return /\s/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value
}

/** Round-trip recognized qualifiers, appending freeText last. */
export function serializeTaskQuery(q: ParsedTaskQuery): string {
  const parts: string[] = []
  if (q.scope === 'pr') {
    parts.push('is:pr')
  } else if (q.scope === 'issue') {
    parts.push('is:issue')
  }
  if (q.state) {
    parts.push(q.state === 'all' ? 'state:all' : `is:${q.state}`)
  }
  if (q.draft) {
    parts.push('is:draft')
  }
  if (q.issueType) {
    parts.push(`type:${quoteIfNeeded(q.issueType)}`)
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

export type TaskQueryFilterKey =
  | 'authors'
  | 'assignee'
  | 'issueType'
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
    case 'issueType':
      parsed.issueType = typeof value === 'string' ? value : null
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
  for (const { value: token, raw } of tokenizeSearchQueryWithRaw(rawQuery.trim())) {
    // Why: parseTaskQuery reads quoted tokens as free text, so "is:closed" and "repo:x/y" must stay quoted.
    const quoted = raw.startsWith('"') || raw.startsWith("'")
    if (!quoted && /^repo:[^\s]+$/i.test(token)) {
      continue
    }
    // Why: this tokenizer has no escape for " inside "...", so re-wrapping would split the phrase into qualifiers.
    if (token.includes('"')) {
      kept.push(raw)
      continue
    }
    // Double quotes because GitHub search ignores single-quoted phrases.
    if (quoted) {
      kept.push(`"${token}"`)
      continue
    }
    if (/\s/.test(token)) {
      const [rawKey, ...rest] = token.split(':')
      if (rest.length > 0) {
        kept.push(`${rawKey}:"${rest.join(':')}"`)
      } else {
        kept.push(`"${token}"`)
      }
    } else {
      kept.push(token)
    }
  }
  return kept.join(' ')
}

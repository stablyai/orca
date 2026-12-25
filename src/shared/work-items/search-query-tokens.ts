export type SearchQueryToken = {
  value: string
  raw: string
}

/** A grouped token's value is its raw text with single-quoted phrases double-quoted. */
type TaskSearchQueryToken = SearchQueryToken & { grouped?: true }

// Named because text such as `node:http` or `index.js:1:1` also contains a colon.
// Not `status` or `category`: advanced search rejects unknown values, as in `crash OR (status:500)`.
export const GITHUB_QUALIFIER =
  /(?:^|[\s(])-?(?:archived|assignee|author|base|blocked-by|blocking|closed|commenter|comments|created|draft|field\.[^\s:(]+|has|head|in|interactions|involves|is|label|language|linked|mentions|merged|milestone|no|org|parent-issue|project|reactions|reason|repo|review|review-involves|review-requested|reviewed-by|state|sub-issue|team|team-review-requested|type|updated|user|user-review-requested):\S/i

// Tasks applies a type or state to the whole search and picks the repository itself, so AND and OR join the other terms.
const WHOLE_SEARCH_FILTER =
  /^(?:is:(?:issue|pr|pull-request|open|closed|merged)|type:(?:issue|pr)|state:(?:open|closed|merged|all)|repo:\S+)$/i

export function quoteSearchValue(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

// Why: an apostrophe inside a word (won't-fix, don't) is text, not an opening quote.
function opensApostropheQuote(text: string, index: number): boolean {
  return text[index] === "'" && !/[\p{L}\p{N}]$/u.test(text.slice(Math.max(0, index - 2), index))
}

export function hasQuoteOpeningApostrophe(value: string): boolean {
  return [...value.matchAll(/'/g)].some((match) => opensApostropheQuote(value, match.index))
}

function readQuotedSegment(
  query: string,
  start: number,
  quote: string,
  unclosedQuotes: Set<string>
): SearchQueryToken {
  if (!unclosedQuotes.has(quote)) {
    let value = ''
    for (let i = start + 1; i < query.length; i += 1) {
      const char = query[i]
      if (char === quote) {
        return { value, raw: query.slice(start, i + 1) }
      }
      const next = query[i + 1]
      value += char === '\\' && (next === quote || next === '\\') ? query[++i] : char
    }
    // Why: later openers of this quote sit inside escaped pairs, so rescanning them would fail too (O(n^2)).
    unclosedQuotes.add(quote)
  }
  // Why: legacy queries left backslashes literal, even immediately before a closing quote.
  const end = query.indexOf(quote, start + 1)
  const raw = query.slice(start, end === -1 ? undefined : end + 1)
  return { value: raw.slice(1, end === -1 ? undefined : -1), raw }
}

// Double quotes because GitHub search ignores single-quoted phrases.
function doubleQuotePhrase({ value, raw }: SearchQueryToken): string {
  return raw.startsWith("'") && !value.includes('"') ? quoteSearchValue(value) : raw
}

export function tokenizeSearchQueryWithRaw(rawQuery: string): SearchQueryToken[] {
  return scanSearchQuery(rawQuery, false)
}

const isOperator = (token?: SearchQueryToken): boolean => /^(?:AND|OR)$/.test(token?.raw ?? '')

const hasOperator = ({ raw }: SearchQueryToken): boolean => /\b(?:AND|OR)\b/.test(raw)

const coversWholeSearch = ({ value, raw }: SearchQueryToken): boolean =>
  !/^["']/.test(raw) && WHOLE_SEARCH_FILTER.test(value)

const isFilter = ({ raw, grouped }: TaskSearchQueryToken): boolean =>
  !grouped && GITHUB_QUALIFIER.test(raw.replace(/["'].*/s, '"'))

/** GitHub reads a space as AND, so an AND matters only with an OR or beside a group without an operator. */
function withoutImpliedAnds(tokens: TaskSearchQueryToken[]): TaskSearchQueryToken[] {
  const hasOr = tokens.some(({ raw }) => raw === 'OR')
  return tokens.filter(({ raw }, index) => {
    const beside = [tokens[index - 1], tokens[index + 1]].filter((token) => token !== undefined)
    const matters = hasOr || beside.some((token) => token.grouped && !hasOperator(token))
    return raw !== 'AND' || (matters && !beside.some(coversWholeSearch))
  })
}

function asGroup({ raw }: SearchQueryToken): TaskSearchQueryToken {
  const [{ value }] = scanSearchQuery(`(${raw})`, true)
  const group = value.slice(1, -1)
  return { value: group, raw: group, grouped: true }
}

/**
 * Keeps filters that an operator joins, as in `label:a OR label:b`, in the text as groups: read as
 * filters, they would leave the operator nothing to join and GitHub would look for both labels.
 * Filters further ahead, where the filter menus put theirs, still apply to the whole search.
 */
function groupJoinedFilters(tokens: TaskSearchQueryToken[]): TaskSearchQueryToken[] {
  const sides: TaskSearchQueryToken[][] = [[]]
  for (const token of tokens) {
    if (isOperator(token)) {
      sides.push([])
    } else if (!coversWholeSearch(token)) {
      sides.at(-1)?.push(token)
    }
  }
  const joined = new Set<TaskSearchQueryToken>()
  let operators = 0
  return tokens
    .filter((token) => {
      if (!isOperator(token)) {
        return true
      }
      const [left, right] = sides.slice(operators, operators + 2)
      operators += 1
      const beside = [...left.slice(-1), ...right.slice(0, 1)]
      if (beside.length < 2 && beside.every(isFilter)) {
        // Nothing to join, as while typing `label:a OR`.
        return false
      }
      // With a word on both sides, the operator joins the words.
      if (left.every(isFilter) || right.every(isFilter)) {
        for (const filter of [...left.slice(-1), ...right].filter(isFilter)) {
          joined.add(filter)
        }
      }
      return true
    })
    .map((token) => (joined.has(token) ? asGroup(token) : token))
}

/** Keeps a group whole when AND or OR is inside or beside it; other parentheses are plain text. */
export function tokenizeTaskSearchQuery(rawQuery: string): TaskSearchQueryToken[] {
  const tokens = withoutImpliedAnds(scanSearchQuery(rawQuery, true))
  return groupJoinedFilters(
    tokens.flatMap((token, index) =>
      !token.grouped ||
      hasOperator(token) ||
      isOperator(tokens[index - 1]) ||
      isOperator(tokens[index + 1])
        ? token
        : scanSearchQuery(token.raw, false)
    )
  )
}

function scanSearchQuery(rawQuery: string, preserveGroups: boolean): TaskSearchQueryToken[] {
  const tokens: TaskSearchQueryToken[] = []
  let value = ''
  let raw = ''
  let grouped = false
  let depth = 0
  const unclosedQuotes = new Set<string>()
  for (let i = 0; i <= rawQuery.length; i += 1) {
    const char = rawQuery[i]
    if (char === undefined || (/\s/.test(char) && (!grouped || depth === 0))) {
      if (raw) {
        tokens.push(grouped ? { value, raw, grouped: true } : { value, raw })
        value = ''
        raw = ''
        grouped = false
      }
    } else if (char === '"' || opensApostropheQuote(rawQuery, i)) {
      const segment = readQuotedSegment(rawQuery, i, char, unclosedQuotes)
      value += grouped ? doubleQuotePhrase(segment) : segment.value
      raw += segment.raw
      i += segment.raw.length - 1
    } else {
      if (preserveGroups && char === '(') {
        grouped ||= depth === 0 && !raw
        depth += 1
      } else if (preserveGroups && char === ')') {
        depth -= 1
        if (depth < 0) {
          return scanSearchQuery(rawQuery, false)
        }
      }
      value += char
      raw += char
    }
  }
  return depth === 0 ? tokens : scanSearchQuery(rawQuery, false)
}

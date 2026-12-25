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

// A type or state covers the whole search, so an AND beside one is implied and an OR joins the other terms.
const TYPE_OR_STATE =
  /^(?:is:(?:issue|pr|pull-request|open|closed|merged)|type:(?:issue|pr)|state:(?:open|closed|merged|all))$/i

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

const isTypeOrState = (token?: SearchQueryToken): boolean => TYPE_OR_STATE.test(token?.raw ?? '')

const isFilter = ({ raw, grouped }: TaskSearchQueryToken): boolean =>
  !grouped && GITHUB_QUALIFIER.test(raw.replace(/["'].*/s, '"'))

/** The filter beside each AND or OR that has only filters on that side. */
function findJoinedFilters(tokens: TaskSearchQueryToken[]): Set<TaskSearchQueryToken> {
  const sides: TaskSearchQueryToken[][] = [[]]
  for (const token of tokens) {
    if (isOperator(token)) {
      sides.push([])
    } else if (!isTypeOrState(token)) {
      sides.at(-1)?.push(token)
    }
  }
  return new Set(
    sides.flatMap((side, index) =>
      side.every(isFilter)
        ? [
            ...(index > 0 ? side.slice(0, 1) : []),
            ...(index < sides.length - 1 ? side.slice(-1) : [])
          ]
        : []
    )
  )
}

function asGroup({ raw }: SearchQueryToken): TaskSearchQueryToken {
  const [{ value }] = scanSearchQuery(`(${raw})`, true)
  return { value: value.slice(1, -1), raw, grouped: true }
}

/**
 * Keeps a group whole when AND or OR is inside or beside it; other parentheses are plain text.
 * A filter that AND or OR joins, as in `label:a OR label:b`, counts as a group: read as a filter,
 * it would leave the operator nothing to join and GitHub would find nothing.
 */
export function tokenizeTaskSearchQuery(rawQuery: string): TaskSearchQueryToken[] {
  const tokens = scanSearchQuery(rawQuery, true).filter(
    ({ raw }, index, all) =>
      raw !== 'AND' || !(isTypeOrState(all[index - 1]) || isTypeOrState(all[index + 1]))
  )
  const joinedFilters = findJoinedFilters(tokens)
  return tokens.flatMap((token, index) => {
    if (joinedFilters.has(token)) {
      return asGroup(token)
    }
    return !token.grouped ||
      /\b(?:AND|OR)\b/.test(token.raw) ||
      isOperator(tokens[index - 1]) ||
      isOperator(tokens[index + 1])
      ? token
      : scanSearchQuery(token.raw, false)
  })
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

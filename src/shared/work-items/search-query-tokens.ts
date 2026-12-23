export type SearchQueryToken = {
  value: string
  raw: string
}

/** A grouped token's value is its raw text with single-quoted phrases double-quoted. */
type TaskSearchQueryToken = SearchQueryToken & { grouped?: true }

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

/** Keeps a group whole when AND or OR is inside or beside it; other parentheses are plain text. */
export function tokenizeTaskSearchQuery(rawQuery: string): TaskSearchQueryToken[] {
  const tokens = scanSearchQuery(rawQuery, true)
  const isOperator = (token?: SearchQueryToken): boolean => /^(?:AND|OR)$/.test(token?.raw ?? '')
  return tokens.flatMap((token, index) =>
    !token.grouped ||
    /\b(?:AND|OR)\b/.test(token.raw) ||
    isOperator(tokens[index - 1]) ||
    isOperator(tokens[index + 1])
      ? token
      : scanSearchQuery(token.raw, false)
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

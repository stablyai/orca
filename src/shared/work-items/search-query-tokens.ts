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

// Only pull requests have reviewers, so these also pick the tab.
const REVIEWER_FILTER = /^(?:review-requested|reviewed-by):/i

// Tasks keeps one of each, so two that AND joins stay in the text.
const REPEATED_SINGLE_FILTER = /^(assignee|review-requested|reviewed-by):.* \1:/i

export function quoteSearchValue(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

/** Quotes the value of `key:value`, or all of a text without a key. */
export function quoteFilterValue(text: string): string {
  const [key, ...rest] = text.split(':')
  return rest.length > 0 ? `${key}:${quoteSearchValue(rest.join(':'))}` : quoteSearchValue(text)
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
  return scanSearchQuery(rawQuery, 'text')
}

const isOperator = ({ raw }: SearchQueryToken): boolean => raw === 'AND' || raw === 'OR'

const coversWholeSearch = ({ value, raw }: SearchQueryToken): boolean =>
  !/^["']/.test(raw) && WHOLE_SEARCH_FILTER.test(value)

const isFilter = ({ raw, grouped }: TaskSearchQueryToken): boolean =>
  !grouped && raw.search(GITHUB_QUALIFIER) === 0

/** An AND or OR and the terms on each side of it, up to the next one. */
type Joint = {
  operator: TaskSearchQueryToken
  left: TaskSearchQueryToken[]
  right: TaskSearchQueryToken[]
}

function findJoints(tokens: TaskSearchQueryToken[]): Joint[] {
  const joints: Joint[] = []
  let left: TaskSearchQueryToken[] = []
  for (const token of tokens) {
    if (isOperator(token)) {
      const right: TaskSearchQueryToken[] = []
      joints.push({ operator: token, left, right })
      left = right
    } else if (!coversWholeSearch(token)) {
      left.push(token)
    }
  }
  return joints
}

const operands = ({ left, right }: Joint): TaskSearchQueryToken[] => [
  ...left.slice(-1),
  ...right.slice(0, 1)
]

// With a word on both sides, the operator joins the words.
const joinsFilters = ({ left, right }: Joint): boolean =>
  left.length > 0 && right.length > 0 && (left.every(isFilter) || right.every(isFilter))

const joinsAuthors = (joint: Joint): boolean =>
  joinsFilters(joint) && operands(joint).every(({ raw }) => /^author:/i.test(raw))

function dropOperators(
  tokens: TaskSearchQueryToken[],
  isNeedless: (joint: Joint) => boolean
): TaskSearchQueryToken[] {
  const joints = findJoints(tokens).filter(isNeedless)
  const needless = new Set(joints.map(({ operator }) => operator))
  return tokens.filter((token) => !needless.has(token))
}

function dropNeedlessOperators(query: TaskSearchQueryToken[]): TaskSearchQueryToken[] {
  const besideWholeSearch = (index: number): boolean =>
    [query[index - 1], query[index + 1]].some((token) => token && coversWholeSearch(token))
  const hasFilters = query.some((token) => isFilter(token) && !coversWholeSearch(token))
  const tokens = dropOperators(
    query.filter(({ raw }, index) => raw !== 'AND' || !besideWholeSearch(index)),
    // As while typing `label:a OR`. Among words alone, GitHub gets the operator as typed.
    (joint) => hasFilters && operands(joint).length < 2
  )
  // The Author filter already means any of its people, and without another OR a space means AND.
  return findJoints(tokens).every((joint) => joint.operator.raw === 'AND' || joinsAuthors(joint))
    ? dropOperators(
        tokens,
        (joint) =>
          !REPEATED_SINGLE_FILTER.test(
            operands(joint)
              .map(({ raw }) => raw)
              .join(' ')
          )
      )
    : tokens
}

/**
 * Keeps parentheses as typed, unless Tasks needs a term in them to pick the tab, state or repository.
 * Those are read like the rest, except with an operator inside or next to them.
 */
function splitGroups(tokens: TaskSearchQueryToken[]): TaskSearchQueryToken[] {
  const joined = new Set(findJoints(tokens).flatMap(operands))
  return tokens.flatMap((token, index) => {
    const staysWhole =
      !token.grouped ||
      /\b(?:AND|OR)\b/.test(token.raw) ||
      joined.has(token) ||
      tokens[index - 1]?.raw === 'NOT'
    const inside = staysWhole ? [] : scanSearchQuery(token.raw, 'skip')
    return inside.some((term) => coversWholeSearch(term) || REVIEWER_FILTER.test(term.raw))
      ? inside
      : token
  })
}

function asGroup({ value, raw }: SearchQueryToken): TaskSearchQueryToken {
  const [group] = scanSearchQuery(`(${raw})`, 'group')
  // A quote that is still open takes the closing parenthesis.
  const text = group.grouped ? group.value.slice(1, -1) : quoteFilterValue(value)
  return { value: text, raw: text, grouped: true }
}

/**
 * Keeps filters that an operator joins, as in `label:a OR label:b`, in the text as groups: read as
 * filters, they would leave the operator nothing to join and GitHub would look for both labels.
 * Filters further ahead, where the filter menus put theirs, still apply to the whole search.
 */
function groupJoinedFilters(tokens: TaskSearchQueryToken[]): TaskSearchQueryToken[] {
  const joints = findJoints(tokens).filter(joinsFilters)
  const joined = new Set(joints.flatMap(({ left, right }) => [...left.slice(-1), ...right]))
  return tokens.map((token) => (joined.has(token) && isFilter(token) ? asGroup(token) : token))
}

/** Whether each side of every OR has a term that matches, also inside parentheses. */
export function everyOrSideHas(rawQuery: string, term: RegExp): boolean {
  let side: TaskSearchQueryToken[] = []
  const sides = [side]
  for (const token of scanSearchQuery(rawQuery, 'group')) {
    if (token.raw === 'OR') {
      side = []
      sides.push(side)
    } else {
      side.push(token)
    }
  }
  const matches = ({ value, raw, grouped }: TaskSearchQueryToken): boolean =>
    grouped ? everyOrSideHas(raw.slice(1, -1), term) : !/^["']/.test(raw) && term.test(value)
  // A side stays empty while its OR is still being typed.
  const typedSides = sides.filter(({ length }) => length > 0)
  return (
    typedSides.length > 0 &&
    typedSides.every((terms) =>
      terms.some((token, index) => terms[index - 1]?.raw !== 'NOT' && matches(token))
    )
  )
}

export function tokenizeTaskSearchQuery(rawQuery: string): TaskSearchQueryToken[] {
  return groupJoinedFilters(splitGroups(dropNeedlessOperators(scanSearchQuery(rawQuery, 'group'))))
}

function scanSearchQuery(
  rawQuery: string,
  parentheses: 'group' | 'text' | 'skip'
): TaskSearchQueryToken[] {
  const separator = parentheses === 'skip' ? /[\s()]/ : /\s/
  const tokens: TaskSearchQueryToken[] = []
  let value = ''
  let raw = ''
  let grouped = false
  let depth = 0
  const unclosedQuotes = new Set<string>()
  for (let i = 0; i <= rawQuery.length; i += 1) {
    const char = rawQuery[i]
    if (char === undefined || (separator.test(char) && (!grouped || depth === 0))) {
      if (raw) {
        if (tokens.at(-1)?.raw === 'NOT' && /^\w/.test(raw) && isFilter({ value, raw })) {
          // GitHub finds nothing for NOT before a filter, only for a minus sign.
          tokens.pop()
          value = `-${value}`
          raw = `-${raw}`
        }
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
      if (parentheses === 'group' && char === '(') {
        grouped ||= depth === 0 && !raw
        depth += 1
      } else if (parentheses === 'group' && char === ')') {
        depth -= 1
        if (depth < 0) {
          return scanSearchQuery(rawQuery, 'text')
        }
      }
      value += char
      raw += char
    }
  }
  return depth === 0 ? tokens : scanSearchQuery(rawQuery, 'text')
}

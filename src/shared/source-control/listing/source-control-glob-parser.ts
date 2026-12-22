const MAX_BRACE_EXPANSIONS = 32

export type CharClassMatcher = {
  negated: boolean
  chars: string
  ranges: { start: number; end: number }[]
}

export type GlobToken =
  | { kind: 'literal'; value: string }
  | { kind: 'anyChar' }
  | { kind: 'star' }
  | { kind: 'globstar' }
  | { kind: 'globstarDir' }
  | { kind: 'charClass'; matcher: CharClassMatcher }

/** Splits comma- or newline-separated rules while keeping escaped commas, `{a,b}`, and `[a,b]` intact. */
export function splitSourceControlFilterPatterns(input: string): string[] {
  const out: string[] = []
  let current = ''
  let escaping = false
  let braceDepth = 0
  let charClassStart = -1

  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index]
    if (escaping) {
      current += `\\${ch}`
      escaping = false
      continue
    }
    if (ch === '\\' && charClassStart === -1) {
      const next = input[index + 1]
      // Escape only syntax characters; leave Windows path separators alone for later normalization.
      if (
        next === ',' ||
        next === '!' ||
        next === '{' ||
        next === '}' ||
        next === '[' ||
        next === ']'
      ) {
        escaping = true
        continue
      }
      current += ch
      continue
    }
    if (charClassStart !== -1) {
      if (ch === ']' && index > charClassStart) {
        charClassStart = -1
      }
    } else if (ch === '[') {
      const next = input[index + 1]
      charClassStart = index + (next === '!' || next === '^' ? 2 : 1)
    } else if (ch === '{') {
      braceDepth += 1
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
    }

    if ((ch === ',' || ch === '\n' || ch === '\r') && braceDepth === 0 && charClassStart === -1) {
      const trimmed = current.trim()
      if (trimmed) {
        out.push(trimmed)
      }
      current = ''
      continue
    }
    current += ch
  }

  if (escaping) {
    current += '\\'
  }
  const trimmed = current.trim()
  if (trimmed) {
    out.push(trimmed)
  }
  return out
}

function findMatchingCharClassEnd(pattern: string, openIndex: number): number {
  let cursor = openIndex + 1
  if (cursor < pattern.length && (pattern[cursor] === '!' || pattern[cursor] === '^')) {
    cursor += 1
  }
  // A leading ']' inside a class is a literal member, not the terminator.
  if (cursor < pattern.length && pattern[cursor] === ']') {
    cursor += 1
  }
  for (; cursor < pattern.length; cursor += 1) {
    if (pattern[cursor] === ']') {
      return cursor
    }
  }
  return -1
}

function findTopLevelBraceGroup(
  pattern: string
): { start: number; end: number; options: string[] } | null {
  let start = -1
  let depth = 0
  let optionStart = -1
  const options: string[] = []

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '{') {
      if (depth === 0) {
        start = i
        optionStart = i + 1
        options.length = 0
      }
      depth += 1
    } else if (ch === ',' && depth === 1) {
      options.push(pattern.slice(optionStart, i))
      optionStart = i + 1
    } else if (ch === '}' && depth > 0) {
      depth -= 1
      if (depth === 0) {
        options.push(pattern.slice(optionStart, i))
        if (options.length > 1) {
          return { start, end: i, options }
        }
        start = -1
        options.length = 0
      }
    }
  }
  return null
}

export function expandBracePatterns(pattern: string): string[] {
  const queue = [pattern]
  const expanded: string[] = []

  while (queue.length > 0 && expanded.length < MAX_BRACE_EXPANSIONS) {
    const current = queue.shift()!
    const group = findTopLevelBraceGroup(current)
    if (!group) {
      expanded.push(current)
      continue
    }
    const prefix = current.slice(0, group.start)
    const suffix = current.slice(group.end + 1)
    for (const option of group.options) {
      if (queue.length + expanded.length >= MAX_BRACE_EXPANSIONS) {
        break
      }
      queue.push(`${prefix}${option}${suffix}`)
    }
  }
  return expanded.length > 0 ? expanded : [pattern]
}

export function hasGlobSyntax(pattern: string): boolean {
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '*' || ch === '?') {
      return true
    }
    if (ch === '[' && findMatchingCharClassEnd(pattern, i) !== -1) {
      return true
    }
    if (ch === '{' && findTopLevelBraceGroup(pattern) !== null) {
      return true
    }
  }
  return false
}

function parseCharClass(content: string): CharClassMatcher {
  let cursor = 0
  let negated = false
  if (content[0] === '!' || content[0] === '^') {
    negated = true
    cursor = 1
  }
  let chars = ''
  const ranges: { start: number; end: number }[] = []
  while (cursor < content.length) {
    if (cursor + 2 < content.length && content[cursor + 1] === '-') {
      const start = content.charCodeAt(cursor)
      const end = content.charCodeAt(cursor + 2)
      ranges.push(start <= end ? { start, end } : { start: end, end: start })
      cursor += 3
    } else {
      chars += content[cursor]
      cursor += 1
    }
  }
  return { negated, chars, ranges }
}

export function tokenizeGlobPattern(pattern: string): GlobToken[] {
  const tokens: GlobToken[] = []
  let literal = ''

  const flushLiteral = (): void => {
    if (literal) {
      tokens.push({ kind: 'literal', value: literal })
      literal = ''
    }
  }

  const pushToken = (token: GlobToken): void => {
    const prev = tokens.at(-1)
    // Collapse adjacent wildcards to keep matching linear without backtracking.
    if (token.kind === 'globstar' && prev?.kind === 'globstar') {
      return
    }
    if (token.kind === 'star' && (prev?.kind === 'star' || prev?.kind === 'globstar')) {
      return
    }
    if (token.kind === 'globstar' && prev?.kind === 'star') {
      tokens[tokens.length - 1] = token
      return
    }
    if (token.kind === 'globstarDir' && prev?.kind === 'globstarDir') {
      return
    }
    tokens.push(token)
  }

  let index = 0
  while (index < pattern.length) {
    const ch = pattern[index]
    if (ch === '*') {
      let end = index
      while (end < pattern.length && pattern[end] === '*') {
        end += 1
      }
      if (end - index >= 2) {
        const atSegmentStart = index === 0 || pattern[index - 1] === '/'
        const followedBySlash = pattern[end] === '/'
        flushLiteral()
        if (atSegmentStart && followedBySlash) {
          pushToken({ kind: 'globstarDir' })
          index = end + 1
        } else {
          pushToken({ kind: 'globstar' })
          index = end
        }
      } else {
        flushLiteral()
        pushToken({ kind: 'star' })
        index = end
      }
      continue
    }
    if (ch === '?') {
      flushLiteral()
      pushToken({ kind: 'anyChar' })
      index += 1
      continue
    }
    if (ch === '[') {
      const closeIndex = findMatchingCharClassEnd(pattern, index)
      if (closeIndex !== -1) {
        flushLiteral()
        pushToken({
          kind: 'charClass',
          matcher: parseCharClass(pattern.slice(index + 1, closeIndex))
        })
        index = closeIndex + 1
        continue
      }
    }
    literal += ch
    index += 1
  }
  flushLiteral()
  return tokens
}

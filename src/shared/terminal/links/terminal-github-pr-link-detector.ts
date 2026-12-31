/* eslint-disable no-control-regex -- ANSI SGR sequences are raw PTY input. */
/** Share chunk carry and dedupe across main’s local/SSH fact scan and renderer remote-runtime/kill-switch byte scans. */

import { type RepoSlug, parseGitHubIssueOrPRLink } from '../../github/repositories/links'
import { isProseUrlTerminator } from '../../text/prose-url-boundary'
import { readUnderscoreEmphasisOpener } from './terminal-http-url-extraction'

const GITHUB_PR_PATH_MARKER = '/pull/'
const TERMINAL_SGR_PATTERN = /\x1b\[[0-?]*[ -/]*m/g
const STYLED_PR_PATH_MARKER = new RegExp(
  GITHUB_PR_PATH_MARKER.split('').join(`(?:${TERMINAL_SGR_PATTERN.source})*`)
)
const TERMINAL_CURSOR_CONTROL_PATTERN = /[\x08\x0b\x0c]/g
const TERMINAL_CONTROL_GUARD = '\ufffd'
const TERMINAL_WHITESPACE_PATTERN = /\s/g
const HTTP_SCHEME_PREFIXES = ['https://', 'http://'] as const
// Every proper prefix of an http(s) scheme ends in one of these chars.
const HTTP_SCHEME_FRAGMENT_LAST_CHARS = 'htps:/'
const TRAILING_TERMINAL_PUNCTUATION = new Set('),.;:!?*`]}\u060C\u061B\u061F\u06D4')
const MAX_CARRY_LENGTH = 512
const MAX_TERMINAL_GITHUB_PR_URL_LENGTH = 2048

export type TerminalGitHubPRLink = {
  url: string
  slug: RepoSlug
  number: number
}

function trimTerminalPunctuationEnd(candidate: string, end: number): number {
  // Why: a backwards scan stays linear; an unanchored `[...]+$` regex backtracks on long punctuation runs.
  while (end > 0 && TRAILING_TERMINAL_PUNCTUATION.has(candidate.charAt(end - 1))) {
    end -= 1
  }
  return end
}

function trimTerminalUrl(candidate: string, underscoreOpener: string): string {
  let end = trimTerminalPunctuationEnd(candidate, candidate.length)
  if (underscoreOpener && candidate.slice(0, end).endsWith(underscoreOpener)) {
    end = trimTerminalPunctuationEnd(candidate, end - underscoreOpener.length)
  }
  return candidate.slice(0, end)
}

function parseTerminalGitHubPRUrl(url: string): TerminalGitHubPRLink | null {
  if (url.includes('\x1b') || url.includes(TERMINAL_CONTROL_GUARD)) {
    return null
  }
  const parsed = parseGitHubIssueOrPRLink(url)
  if (!parsed || parsed.type !== 'pr') {
    return null
  }
  return { url, slug: parsed.slug, number: parsed.number }
}

function endsWithHttpSchemePrefixFragment(value: string): string {
  if (!HTTP_SCHEME_FRAGMENT_LAST_CHARS.includes(value.at(-1) ?? '')) {
    return ''
  }
  for (const prefix of HTTP_SCHEME_PREFIXES) {
    for (let length = Math.min(prefix.length - 1, value.length); length > 0; length--) {
      if (value.endsWith(prefix.slice(0, length))) {
        return value.slice(value.length - length)
      }
    }
  }
  return ''
}

function lastIndexOfHttpScheme(value: string, fromIndex?: number): number {
  let lastIndex = -1
  for (const prefix of HTTP_SCHEME_PREFIXES) {
    const candidate =
      fromIndex === undefined ? value.lastIndexOf(prefix) : value.lastIndexOf(prefix, fromIndex)
    if (candidate > lastIndex) {
      lastIndex = candidate
    }
  }
  return lastIndex
}

function withUnderscoreEmphasisOpener(value: string, fragment: string): string {
  return fragment === ''
    ? ''
    : readUnderscoreEmphasisOpener(value, value.length - fragment.length) + fragment
}

function getPotentialGitHubPRCarry(value: string): string {
  // Only the capped suffix can survive; avoid a full-chunk scan on every PTY write.
  const windowStart = value.length > MAX_CARRY_LENGTH ? value.length - MAX_CARRY_LENGTH : 0
  const tailWindow = windowStart === 0 ? value : value.slice(windowStart)
  const schemeIndexInWindow = lastIndexOfHttpScheme(tailWindow)
  if (schemeIndexInWindow !== -1) {
    const schemeIndex = windowStart + schemeIndexInWindow
    // Whitespace after the latest scheme already ended every earlier URL, so only a trailing scheme fragment can carry.
    return hasTerminalUrlWhitespaceFrom(value, schemeIndex)
      ? withUnderscoreEmphasisOpener(value, endsWithHttpSchemePrefixFragment(tailWindow)) ||
          readUnderscoreEmphasisOpener(value, value.length)
      : readUnderscoreEmphasisOpener(value, schemeIndex) + value.slice(schemeIndex)
  }

  const fragment = endsWithHttpSchemePrefixFragment(tailWindow)
  const carry = withUnderscoreEmphasisOpener(value, fragment)
  const underscoreOpener = fragment === '' ? readUnderscoreEmphasisOpener(value, value.length) : ''
  if (carry === '' && underscoreOpener === '') {
    return ''
  }
  if (windowStart > 0) {
    // An earlier URL still unterminated past the cap owns the suffix; do not resurrect it from a fragment.
    const earlierSchemeIndex = lastIndexOfHttpScheme(value, windowStart - 1)
    if (earlierSchemeIndex !== -1 && !hasTerminalUrlWhitespaceFrom(value, earlierSchemeIndex)) {
      return ''
    }
  }
  return carry || underscoreOpener
}

function hasTerminalUrlWhitespaceFrom(value: string, start: number): boolean {
  // Why: one native regex scan; a per-char test cost ~0.6 ms on a 64 KB chunk with no whitespace.
  TERMINAL_WHITESPACE_PATTERN.lastIndex = start
  return TERMINAL_WHITESPACE_PATTERN.test(value)
}

type TerminalUrlCandidate = {
  rawUrl: string
  startIndex: number
  endIndex: number
}

function isTerminalUrlTerminator(char: string): boolean {
  return (
    char === '"' ||
    char === "'" ||
    char === '<' ||
    char === '>' ||
    // Why: `|` ends a URL in unspaced shell pipes (`gh pr view --json url -q .url|pbcopy`) and table cells, as in HTTP_URL_EXCLUDED_CHARS.
    char === '|' ||
    /\s/.test(char) ||
    (char.charCodeAt(0) > 0x7f && isProseUrlTerminator(char))
  )
}

// Why: zero-width BEL, ST (ESC backslash) and OSC (ESC ]) sequences delimit OSC 8 hyperlink URIs.
function isTerminalOscBoundary(value: string, index: number): boolean {
  const char = value.charAt(index)
  if (char !== '\x1b') {
    return char === '\x07'
  }
  const next = value.charAt(index + 1)
  return next === '\\' || next === ']'
}

// Why: a `](` starts a Markdown link target (`[https://a.com/x](https://a.com/y)`), as in terminal-http-url-extraction.
function isMarkdownLinkTargetStart(value: string, index: number): boolean {
  return value.charCodeAt(index) === 0x28 && value.charCodeAt(index - 1) === 0x5d
}

function findTerminalUrlCandidateEnd(value: string, start: number): number {
  const scanEnd = Math.min(value.length, start + MAX_TERMINAL_GITHUB_PR_URL_LENGTH + 1)
  for (let index = start; index < scanEnd; index += 1) {
    if (
      isTerminalUrlTerminator(value.charAt(index)) ||
      isTerminalOscBoundary(value, index) ||
      isMarkdownLinkTargetStart(value, index)
    ) {
      return index
    }
  }
  return scanEnd
}

function* iterateTerminalUrlCandidates(value: string): Generator<TerminalUrlCandidate> {
  const nextSchemeIndexes = HTTP_SCHEME_PREFIXES.map((prefix) => value.indexOf(prefix))
  let searchStart = 0

  while (searchStart < value.length) {
    let candidateStart = -1
    for (const index of nextSchemeIndexes) {
      if (index !== -1 && (candidateStart === -1 || index < candidateStart)) {
        candidateStart = index
      }
    }
    if (candidateStart === -1) {
      return
    }

    const candidateEnd = findTerminalUrlCandidateEnd(value, candidateStart)
    const rawUrl = value.slice(candidateStart, candidateEnd)
    searchStart = Math.max(candidateEnd, candidateStart + 1)
    for (let index = 0; index < HTTP_SCHEME_PREFIXES.length; index++) {
      if (nextSchemeIndexes[index] !== -1 && nextSchemeIndexes[index]! < searchStart) {
        nextSchemeIndexes[index] = value.indexOf(HTTP_SCHEME_PREFIXES[index]!, searchStart)
      }
    }
    if (
      rawUrl.length > MAX_TERMINAL_GITHUB_PR_URL_LENGTH ||
      !rawUrl.includes(GITHUB_PR_PATH_MARKER)
    ) {
      continue
    }

    yield { rawUrl, startIndex: candidateStart, endIndex: candidateEnd }
  }
}

export function createTerminalGitHubPRLinkDetector(): (data: string) => TerminalGitHubPRLink[] {
  let carry = ''
  const seenUrls = new Set<string>()

  return (data: string): TerminalGitHubPRLink[] => {
    const rawCombined = carry ? carry + data : data

    // Skip multi-pass normalization when the chunk cannot contain a PR URL.
    if (
      !rawCombined.includes(GITHUB_PR_PATH_MARKER) &&
      (!rawCombined.includes('\x1b') ||
        !rawCombined.includes('://') ||
        !STYLED_PR_PATH_MARKER.test(rawCombined))
    ) {
      carry = getPotentialGitHubPRCarry(rawCombined)
      return []
    }
    // Why: SGR styling has no screen width, so removing it is safe. Cursor
    // controls get a guard; other escape sequences remain URL-invalid.
    const combined = rawCombined
      .replace(TERMINAL_SGR_PATTERN, '')
      .replace(TERMINAL_CURSOR_CONTROL_PATTERN, TERMINAL_CONTROL_GUARD)

    const links: TerminalGitHubPRLink[] = []
    // Scan candidates directly so huge pasted lines containing /pull/ do not trigger a whole-chunk global regex.
    for (const { rawUrl, startIndex, endIndex } of iterateTerminalUrlCandidates(combined)) {
      // Wait for a boundary: more PR-number digits may arrive in the next chunk.
      if (endIndex === combined.length) {
        continue
      }

      // Why: OSC 8 emitters like Codex wrap every cell of one link, so skip repeats before parsing.
      const url = trimTerminalUrl(rawUrl, readUnderscoreEmphasisOpener(combined, startIndex))
      if (seenUrls.has(url)) {
        continue
      }
      const parsed = parseTerminalGitHubPRUrl(url)
      if (!parsed) {
        continue
      }
      seenUrls.add(parsed.url)
      links.push(parsed)
    }

    carry = getPotentialGitHubPRCarry(rawCombined)
    return links
  }
}

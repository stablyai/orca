import { withoutNativeChatVisualDirectiveLines } from '../native-chat/visuals/native-chat-visual-directive'

// Code spans stand aside as numbered placeholders, so marks around them still pair. Built at runtime:
// a literal control or private-use character in source is rewritten raw by the formatter and bundler.
const OPEN = String.fromCharCode(1)
const CLOSE = String.fromCharCode(2)
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g')
const DELIMITERS = new RegExp(`[${OPEN}${CLOSE}]`, 'g')

const DEFAULT_PREVIEW_SCAN_LIMIT = 4_000
const PREVIEW_SCAN_MULTIPLIER = 8
const PREVIEW_SCAN_OVERHEAD = 64

// Single-line text without Markdown metacharacters or leading list markers skips all regex passes.
const MARKDOWN_SYNTAX_HINT = /[\r\n\u2028\u2029*_`[\]#>|~\\]/
const LEADING_LIST_MARKER = /^\s*(?:[-+]|\d+[.)])(?:\s|$)/
const FENCE_OPEN = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const CODE_SPAN_OR_ESCAPE = /(`+)(.+?)\1|\\([\\`*_{}[\]()#+\-.!~|>])/g
const MARKDOWN_LINK = /!?\[([^\]]*)\]\([^()]*(?:\([^()]*\)[^()]*)*\)/g
const BARE_URL = /https?:\/\/[^\s<>[\]]+/g
const GLOB_DOUBLE_STAR = /(^|[\s([{"',;:=])(\*\*)(?=\/)|(\/)(\*\*)(?=$|[\s/,;.)\]}'"])/g
const LOWERCASE_DUNDER_TOKEN = /(^|[^\w_/\\])(__[a-z][a-z0-9_]*__)(?=$|[^\w_./\\]|\.(?!\w))/g
// Preview cuts can leave opening markers. Keep spaced numeric powers such as `2 **3` intact.
const UNCLOSED_PREVIEW_OPENER =
  /(\d\s+\*\*(?=\d))|(^|[\s\p{Ps}\p{Pi}"'，。！？、：；\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])(?:(?:\*{2,3}|_{2,3}(?!(?:dirname|filename)\b)|~~)(?=[\p{L}\p{N}\p{Ps}\p{Pi}"'…]|\.{3}|$)|`+)/gu

function slicePreservingSurrogates(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value
  }
  const sliced = value.slice(0, maxLength)
  const last = sliced.charCodeAt(sliced.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced
}

function trimBareUrlBoundary(url: string, precedingChar: string | undefined): string {
  let end = url.length
  while (end > 0) {
    const ch = url[end - 1]
    if (ch === '.' || ch === ',' || ch === ';' || ch === ':' || ch === '!' || ch === '?') {
      end -= 1
      continue
    }
    if (ch === ')' && !url.slice(0, end).includes('(')) {
      end -= 1
      continue
    }
    if ((ch === '*' || ch === '_' || ch === '~') && precedingChar === ch) {
      end -= 1
      continue
    }
    break
  }
  return url.slice(0, end)
}

/** One line of Markdown as plain words: no `**`, `*`, `#`, list marks, code ticks or link syntax.
 *  Code spans, backslash escapes, URLs, globs (`*.log`, `src/**`), `_segment_` paths and `__dunder__` / `snake_case` survive. */
export function markdownPlainLine(line: string, stripUnclosedOpeners = false): string {
  const spans: string[] = []
  const protect = (value: string): string => `${OPEN}${spans.push(value) - 1}${CLOSE}`
  const restore = (value: string, stripUnclosed = false): string =>
    (stripUnclosed ? value.replace(UNCLOSED_PREVIEW_OPENER, '$1$2') : value).replace(
      PLACEHOLDER,
      (_, index: string) => spans[Number(index)] ?? ''
    )
  // The delimiters are dropped from the input first, so only real placeholders are expanded back.
  return restore(
    line
      .replace(DELIMITERS, '')
      .replace(CODE_SPAN_OR_ESCAPE, (_, _ticks: string, code: string, escaped: string) =>
        protect(escaped ?? code)
      )
      .trim()
      .replace(/^(?:(?:#{1,6}|>|[-*+]|\d+[.)])(?:\s+|$))+/, '')
      .replace(MARKDOWN_LINK, '$1')
      .replace(BARE_URL, (url: string, offset: number, full: string) => {
        const core = trimBareUrlBoundary(url, offset > 0 ? full[offset - 1] : undefined)
        if (!core || core === 'http://' || core === 'https://') {
          return url
        }
        return `${protect(restore(core))}${url.slice(core.length)}`
      })
      .replace(
        GLOB_DOUBLE_STAR,
        (
          _,
          leadPrefix: string | undefined,
          leadStars: string | undefined,
          slash: string | undefined,
          slashStars: string | undefined
        ) => `${leadPrefix ?? slash ?? ''}${protect(leadStars ?? slashStars ?? '**')}`
      )
      .replace(
        LOWERCASE_DUNDER_TOKEN,
        (_, prefix: string, token: string) => `${prefix}${protect(token)}`
      )
      .replace(/\*\*\*(\S.*?[^\s/]|[^\s/])\*\*\*/g, '$1')
      .replace(/(^|[^\w_/\\])___(\S.*?\S|\S)___(?=$|[^\w_./\\]|\.(?!\w))/g, '$1$2')
      .replace(/\*\*([^\s*](?:(?!\*\*).)*?[^\s*/]|[^\s*/])\*\*/g, '$1')
      .replace(
        /(^|[^\w_/\\])__([^\s_](?:(?!__).)*?[^\s_]|[^\s_])__(?=$|[^\w_./\\]|\.(?!\w))/g,
        '$1$2'
      )
      .replace(/~~(\S.*?\S|\S)~~/g, '$1')
      .replace(/(^|[^\w*])\*([^\s*](?:[^*]*?[^\s*])?)\*(?=$|[^\w*./]|\.(?!\w))/g, '$1$2')
      .replace(/(^|[^\w_/\\])_([^\s_](?:[^_]*?[^\s_])?)_(?=$|[^\w_./\\]|\.(?!\w))/g, '$1$2'),
    stripUnclosedOpeners
  ).trim()
}

export type MarkdownPreviewTextOptions = {
  /** Tool stdout/stderr (e.g. `git branch`'s `* main`) is not Markdown prose and stays unstripped. */
  isToolOutput?: boolean
  /** Bounds the scan window when the caller truncates to a short preview cap. */
  maxLength?: number
}

/** One-line plain-text preview of Markdown prose for agent and chat lists, computed once on ingest. */
export function markdownPreviewText(text: string, options?: MarkdownPreviewTextOptions): string {
  if (!text) {
    return ''
  }
  const scanLimit =
    options?.maxLength !== undefined
      ? options.maxLength * PREVIEW_SCAN_MULTIPLIER + PREVIEW_SCAN_OVERHEAD
      : DEFAULT_PREVIEW_SCAN_LIMIT
  if (options?.isToolOutput) {
    return slicePreservingSurrogates(text, scanLimit).replace(/\s+/g, ' ').trim()
  }
  const visible = slicePreservingSurrogates(withoutNativeChatVisualDirectiveLines(text), scanLimit)
  if (!visible) {
    return ''
  }
  if (!MARKDOWN_SYNTAX_HINT.test(visible) && !LEADING_LIST_MARKER.test(visible)) {
    return visible.replace(/\s+/g, ' ').trim()
  }
  let fence: string | null = null
  const parts: string[] = []
  for (const rawLine of visible.split(/\r?\n|[\u2028\u2029]/)) {
    if (fence) {
      const closer = FENCE_CLOSE.exec(rawLine)?.[1]
      if (closer !== undefined && closer[0] === fence[0] && closer.length >= fence.length) {
        fence = null
      } else {
        const trimmed = rawLine.trim()
        if (trimmed) {
          parts.push(trimmed)
        }
      }
      continue
    }
    const opener = FENCE_OPEN.exec(rawLine)?.[1]
    if (opener) {
      fence = opener
      continue
    }
    if (/^\s*\|/.test(rawLine)) {
      continue
    }
    const plain = markdownPlainLine(rawLine, true)
    if (plain) {
      parts.push(plain)
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

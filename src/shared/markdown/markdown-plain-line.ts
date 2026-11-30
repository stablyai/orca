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
const MARKDOWN_SYNTAX_HINT = /[\r\n\u2028\u2029*_`[\]#>|~]/
const LEADING_LIST_MARKER = /^\s*(?:[-+]|\d+[.)])(?:\s|$)/
const FENCE_OPEN = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

function slicePreservingSurrogates(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value
  }
  const sliced = value.slice(0, maxLength)
  const last = sliced.charCodeAt(sliced.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced
}

/** One line of Markdown as plain words: no `**`, `*`, `#`, list marks, code ticks or link syntax.
 *  Code spans keep their contents as written; globs (`*.log`, `src/**`) and `snake_case` survive. */
export function markdownPlainLine(line: string): string {
  const spans: string[] = []
  // The delimiters are dropped from the input first, so only real code spans become placeholders.
  return line
    .replace(DELIMITERS, '')
    .replace(/(`+)(.+?)\1/g, (_, _ticks: string, code: string) => {
      return `${OPEN}${spans.push(code) - 1}${CLOSE}`
    })
    .trim()
    .replace(/^(?:(?:#{1,6}|>|[-*+]|\d+[.)])(?:\s+|$))+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*\*(\S.*?[^\s/]|[^\s/])\*\*\*/g, '$1')
    .replace(/(^|[^\w_])___(\S.*?\S|\S)___(?=[^\w_]|$)/g, '$1$2')
    .replace(/\*\*(\S.*?[^\s/]|[^\s/])\*\*/g, '$1')
    .replace(/(^|[^\w_])__(\S.*?\S|\S)__(?=[^\w_]|$)/g, '$1$2')
    .replace(/~~(\S.*?\S|\S)~~/g, '$1')
    .replace(/(^|[^\w*])\*([^\s*](?:[^*]*?[^\s*])?)\*(?=$|[^\w*./]|\.(?!\w))/g, '$1$2')
    .replace(/(^|[^\w_])_([^\s_](?:[^_]*?[^\s_])?)_(?=$|[^\w_./]|\.(?!\w))/g, '$1$2')
    .replace(PLACEHOLDER, (_, index: string) => spans[Number(index)] ?? '')
    .trim()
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
    const plain = markdownPlainLine(rawLine)
    if (plain) {
      parts.push(plain)
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

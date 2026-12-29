import type { PhrasingContent } from 'mdast'
import type { Extension } from 'mdast-util-from-markdown'
import type { Processor } from 'unified'
import {
  createMarkdownFenceRangeCursor,
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  getMarkdownFenceRanges,
  skipMarkdownLineBreak
} from '../markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '../markdown/markdown-indented-code-cursor'
import { indexCodeSpans, isEscapedAt } from '../markdown/markdown-plain-delimiters'

const OPEN = '<code data-jira>'
const CLOSE = '</code>'

// GFM backticks in a table can represent only even runs of backslashes before a pipe.
const NEEDS_TAG = /(?:^|[^\\])(?:\\\\)*\\\|/
const TABLE_DELIMITER = /^\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/
const TABLE_CELL = /(?:\\.|[^\\|])+/g
const TAGGED_CODE = /<code data-jira>(?:\\>|[^>\n])*<\/code>/g

export function jiraInlineCode(value: string, inTable = false): string {
  if (inTable && NEEDS_TAG.test(value)) {
    return escapeJiraTableCode(value)
  }
  let longest = 0
  for (const match of value.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length)
  }
  const fence = '`'.repeat(longest + 1)
  const padding = /^`|`$|^ .* $/s.test(value) && /[^ ]/.test(value) ? ' ' : ''
  return `${fence}${padding}${value}${padding}${fence}`
}

function escapeJiraTableCode(value: string): string {
  const escaped = value.replace(/[\\|`*_~[\]<>&$]/g, '\\$&')
  // Mobile's Markdown parser keeps escapes verbatim inside an autolink.
  const literal = escaped.includes('://')
    ? escaped.replace(/\S+/g, (word) =>
        word.includes('\\') ? word.replaceAll('://', '\\://') : word
      )
    : escaped
  return OPEN + literal + CLOSE
}

function readJiraTableCode(raw: string): string | undefined {
  const value = raw.slice(OPEN.length, -CLOSE.length).replace(/\\(.)/g, '$1')
  return escapeJiraTableCode(value) === raw ? value : undefined
}

export function jiraPromptMarkdown(text: string): string {
  return replaceJiraTableCode(text, (value, raw) =>
    NEEDS_TAG.test(value)
      ? jiraInlineCode(
          value.replaceAll('|', (_, offset: number) => (isEscapedAt(value, offset) ? '|' : '\\|'))
        )
      : raw
  )
}

export function stripJiraTableCode(text: string): string {
  return replaceJiraTableCode(text, () => ' ')
}

function replaceJiraTableCode(
  text: string,
  replace: (value: string, raw: string) => string
): string {
  if (!text.includes(OPEN)) {
    return text
  }
  let fences = createMarkdownFenceTracker()
  const indented = createMarkdownIndentedCodeCursor(text, getMarkdownFenceRanges(text))
  let container = ''
  let nextRow = -1
  let tablePrefix = ''
  return text.replace(/[^\r\n]+/g, (row, start: number) => {
    // A quote or list can end before its fence does.
    if (container && !row.startsWith(container)) {
      fences = createMarkdownFenceTracker()
      container = ''
    }
    if (fences.consume(row.slice(container.length))) {
      container = ''
      return row
    }
    if (fences.insideFence || indented(start)) {
      return row
    }
    const prefix = /^[> \t]*(?:(?:[*+-]|\d+[.)])[ \t][> \t]*)?/.exec(row)?.[0] ?? ''
    const body = row.slice(prefix.length).trimEnd()
    if (fences.consume(body)) {
      container = prefix.replace(/>[ \t]+$/, '>').replace(/[^> \t]/g, ' ')
      return row
    }
    if (!body.includes('|')) {
      return row
    }
    const next = skipMarkdownLineBreak(text, start + row.length)
    if (start !== nextRow || prefix !== tablePrefix) {
      const continuation = prefix.replace(/[^> \t]/g, ' ')
      const line = text.slice(next, findMarkdownLineEnd(text, next))
      const delimiter = line.slice(continuation.length)
      if (
        !body.startsWith('|') ||
        !body.endsWith('|') ||
        !line.startsWith(continuation) ||
        !TABLE_DELIMITER.test(delimiter) ||
        body.replace(TABLE_CELL, '') !== delimiter.replace(TABLE_CELL, '')
      ) {
        return row
      }
      tablePrefix = continuation
    }
    nextRow = next
    if (!body.includes(OPEN)) {
      return row
    }
    // A backtick in one cell cannot open a code span in the next.
    return row.replace(TABLE_CELL, (cell) => {
      if (!cell.includes(OPEN)) {
        return cell
      }
      const inCode = createMarkdownFenceRangeCursor([...indexCodeSpans(cell)])
      return cell.replace(TAGGED_CODE, (raw, offset: number) => {
        if (inCode(offset) || isEscapedAt(cell, offset)) {
          return raw
        }
        const value = readJiraTableCode(raw)
        return value === undefined ? raw : replace(value, raw)
      })
    })
  })
}

function restoreCode(nodes: PhrasingContent[], source: string, offset: number): void {
  let open = -1
  let write = 0
  for (const node of nodes) {
    if (node.type === 'link') {
      restoreCode(node.children, source, offset)
    }
    if (node.type === 'html' && node.value === OPEN) {
      open = write
    } else if (node.type === 'html' && node.value === CLOSE && open >= 0) {
      const start = nodes[open].position?.start
      const end = node.position?.end
      if (start?.offset !== undefined && end?.offset !== undefined) {
        // Read the source because GFM may already have autolinked part of the code.
        const value = readJiraTableCode(source.slice(start.offset - offset, end.offset - offset))
        if (value !== undefined) {
          nodes[open] = { type: 'inlineCode', value, position: { start, end } }
          write = open + 1
          open = -1
          continue
        }
      }
      open = -1
    }
    nodes[write++] = node
  }
  nodes.length = write
}

const jiraTableCode: Extension = {
  exit: {
    tableContent(token) {
      const cell = this.stack.at(-1)
      if (
        cell?.type !== 'tableCell' ||
        !cell.children.some((node) => node.type === 'html' || node.type === 'link')
      ) {
        return
      }
      const source = this.sliceSerialize(token)
      if (source.includes(OPEN)) {
        restoreCode(cell.children, source, token.start.offset)
      }
    }
  }
}

export function remarkJiraTableCode(this: Processor): void {
  const data = this.data()
  data.fromMarkdownExtensions = [...(data.fromMarkdownExtensions ?? []), jiraTableCode]
}

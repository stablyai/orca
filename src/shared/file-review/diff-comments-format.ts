import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import type { DiffComment } from './diff-comment-types'

function isMarkdownComment(comment: Pick<DiffComment, 'source'>): boolean {
  return comment.source === 'markdown'
}

// Keep the pasted review-note contract deterministic and quote-safe across clients/agents.
export function formatDiffComment(c: DiffComment, includeMarkdownExcerpts = true): string {
  const escaped = c.body
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
  const locationLabel =
    c.lineNumber === 0
      ? 'Scope: file'
      : c.startLine !== undefined && c.startLine !== c.lineNumber
        ? `Lines: ${c.startLine}-${c.lineNumber}`
        : `Line: ${c.lineNumber}`
  // Line numbers go stale once the file is edited; the text the note was left on still locates it.
  const excerpt = c.selectedText?.trimEnd()
  const comment = `User comment: "${escaped}"`
  if (isMarkdownComment(c)) {
    return [
      `File: ${c.filePath}`,
      'Source: markdown',
      locationLabel,
      // The empty line ends the quote; without it Markdown pulls the comment in.
      ...(includeMarkdownExcerpts && excerpt
        ? ['Excerpt:', `${quoteMarkdownNoteExcerpt(excerpt)}\n`]
        : []),
      comment
    ].join('\n')
  }
  // The comment goes before the code, or a chat folds it away under a long excerpt.
  return [
    `File: ${c.filePath}`,
    locationLabel,
    comment,
    ...(excerpt ? ['Excerpt:', fenceCodeExcerpt(excerpt)] : [])
  ].join('\n')
}

const MAX_MARKDOWN_EXCERPT_LENGTH = 1200

export function limitMarkdownNoteExcerpt(text: string): string {
  return text.length > MAX_MARKDOWN_EXCERPT_LENGTH
    ? `${sliceAtCodeUnitLimit(text, MAX_MARKDOWN_EXCERPT_LENGTH - 3)}...`
    : text
}

export function quoteMarkdownNoteExcerpt(text: string): string {
  return `> ${limitMarkdownNoteExcerpt(text).replace(/\r\n|\r|\n/g, '\n> ')}`
}

/** Fenced, or a chat draws code as Markdown: `#` as a heading, tags not at all. */
function fenceCodeExcerpt(code: string): string {
  const runs = code.match(/`+/g) ?? []
  const fence = '`'.repeat(runs.reduce((longest, run) => Math.max(longest, run.length + 1), 3))
  return `${fence}\n${code}\n${fence}`
}

export function formatDiffComments(
  comments: readonly DiffComment[],
  includeMarkdownExcerpts = true
): string {
  return comments.map((comment) => formatDiffComment(comment, includeMarkdownExcerpts)).join('\n\n')
}

import type { DiffComment } from './diff-comment-types'

function isMarkdownComment(comment: Pick<DiffComment, 'source'>): boolean {
  return comment.source === 'markdown'
}

// Keep the pasted review-note contract deterministic and quote-safe across clients/agents.
export function formatDiffComment(c: DiffComment): string {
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
  return [
    `File: ${c.filePath}`,
    ...(isMarkdownComment(c) ? ['Source: markdown'] : []),
    locationLabel,
    ...(excerpt
      ? [
          'Excerpt:',
          // The empty line ends the quote; without it Markdown pulls the comment in.
          isMarkdownComment(c)
            ? `${quoteMarkdownNoteExcerpt(excerpt)}\n`
            : fenceCodeExcerpt(excerpt)
        ]
      : []),
    `User comment: "${escaped}"`
  ].join('\n')
}

export function quoteMarkdownNoteExcerpt(text: string): string {
  return `> ${text.replace(/\r\n|\r|\n/g, '\n> ')}`
}

/** Fenced, or a chat draws code as Markdown: `#` as a heading, tags not at all. */
function fenceCodeExcerpt(code: string): string {
  const runs = code.match(/`+/g) ?? []
  const fence = '`'.repeat(runs.reduce((longest, run) => Math.max(longest, run.length + 1), 3))
  return `${fence}\n${code}\n${fence}`
}

export function formatDiffComments(comments: readonly DiffComment[]): string {
  return comments.map(formatDiffComment).join('\n\n')
}

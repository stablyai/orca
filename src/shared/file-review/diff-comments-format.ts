import type { DiffComment } from './diff-comment-types'

function isMarkdownComment(comment: Pick<DiffComment, 'source'>): boolean {
  return comment.source === 'markdown'
}

// Keep the pasted review-note contract deterministic and quote-safe across clients/agents.
function escapeBody(body: string): string {
  return body
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
}

export function formatDiffComment(c: DiffComment): string {
  const escaped = escapeBody(c.body)
  const locationLabel =
    c.lineNumber === 0
      ? 'Scope: file'
      : c.startLine !== undefined && c.startLine !== c.lineNumber
        ? `Lines: ${c.startLine}-${c.lineNumber}`
        : `Line: ${c.lineNumber}`
  if (c.aiReview) {
    return [
      `File: ${c.filePath}`,
      locationLabel,
      `Review finding (${formatAiReviewers(c.aiReview)}): ${oneLine(c.aiReview.title)}`,
      `Details: "${escaped}"`,
      // Each reviewer that joined this note keeps its own diagnosis.
      ...(c.aiReview.also ?? []).flatMap((entry) => [
        `Also flagged (${oneLine(entry.reviewerLabel)}, ${entry.severity}${alsoLines(entry)}): ${oneLine(entry.title)}`,
        `Details: "${escapeBody(entry.body)}"`
      ])
    ].join('\n')
  }
  // Line numbers go stale once the file is edited; the text the note was left on still locates it.
  const excerpt = c.selectedText?.trimEnd()
  const comment = `User comment: "${escaped}"`
  if (isMarkdownComment(c)) {
    return [
      `File: ${c.filePath}`,
      'Source: markdown',
      locationLabel,
      // The empty line ends the quote; without it Markdown pulls the comment in.
      ...(excerpt ? ['Excerpt:', `${quoteMarkdownNoteExcerpt(excerpt)}\n`] : []),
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

// Reviewer text stays on its line so it cannot add fields to the note an agent reads.
function oneLine(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').trim()
}

function alsoLines(entry: { startLine?: number; lineNumber?: number }): string {
  if (entry.lineNumber === undefined || entry.lineNumber === 0) {
    return ''
  }
  return entry.startLine !== undefined && entry.startLine !== entry.lineNumber
    ? `, lines ${entry.startLine}-${entry.lineNumber}`
    : `, line ${entry.lineNumber}`
}

function formatAiReviewers(tag: NonNullable<DiffComment['aiReview']>): string {
  return [
    { reviewerLabel: tag.reviewerLabel, severity: tag.ownSeverity ?? tag.severity },
    ...(tag.also ?? [])
  ]
    .map((entry) => `${oneLine(entry.reviewerLabel)}, ${entry.severity}`)
    .join('; ')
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

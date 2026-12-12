import type { DiffComment, ReviewedCommit } from './diff-comment-types'
import { parseReviewedCommit } from './diff-comment-schema'

function commitHeading({ commitOid, parentOid }: ReviewedCommit): string {
  return `Review notes on commit ${commitOid} (${parentOid === null ? 'empty tree' : `parent ${parentOid}`}):`
}

export function formatDiffComment(comment: DiffComment): string {
  return formatDiffComments([comment])
}

function isMarkdownComment(comment: Pick<DiffComment, 'source'>): boolean {
  return comment.source === 'markdown'
}

// Keep the pasted review-note contract deterministic and quote-safe across clients/agents.
function formatDiffCommentBody(c: DiffComment): string {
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
  if (!isMarkdownComment(c)) {
    return [`File: ${c.filePath}`, locationLabel, `User comment: "${escaped}"`].join('\n')
  }
  // Line numbers go stale once the file is edited; the text the note was left on still locates it.
  const excerpt = c.selectedText?.trim()
  return [
    `File: ${c.filePath}`,
    'Source: markdown',
    locationLabel,
    ...(excerpt ? [`Excerpt:\n${quoteMarkdownNoteExcerpt(excerpt)}`] : []),
    `User comment: "${escaped}"`
  ].join('\n')
}

export function quoteMarkdownNoteExcerpt(text: string): string {
  return `> ${text.replace(/\r\n|\r|\n/g, '\n> ')}`
}

export function formatDiffComments(comments: readonly DiffComment[]): string {
  const unanchored: string[] = []
  const groups = new Map<string, string[]>()
  for (const comment of comments) {
    const body = formatDiffCommentBody(comment)
    const reviewedCommit = comment.reviewedCommit && parseReviewedCommit(comment.reviewedCommit)
    if (!reviewedCommit) {
      unanchored.push(body)
      continue
    }
    const heading = commitHeading(reviewedCommit)
    const group = groups.get(heading)
    if (group) {
      group.push(body)
    } else {
      groups.set(heading, [body])
    }
  }
  return [
    ...unanchored,
    ...Array.from(groups, ([heading, bodies]) => `${heading}\n${bodies.join('\n\n')}`)
  ].join('\n\n')
}

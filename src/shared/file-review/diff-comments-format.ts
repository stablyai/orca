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

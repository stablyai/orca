import { describe, expect, it } from 'vitest'
import { applyDiffCommentWrite, mergeDiffCommentMutation } from './diff-comment-mutation'
import type { DiffComment } from './diff-comment-types'

const note = (extra: Partial<DiffComment> = {}): DiffComment => ({
  id: 'n',
  worktreeId: 'w',
  filePath: 'a.ts',
  lineNumber: 3,
  body: 'finding',
  createdAt: 1,
  side: 'modified',
  ...extra
})

describe('mergeDiffCommentMutation', () => {
  it('keeps a person’s edit made after a stale writer read its base', () => {
    const base = [note()]
    const edited = note({ body: 'my words', updatedAt: 5 })
    expect(mergeDiffCommentMutation(base, [edited], [])).toEqual([edited])
    expect(mergeDiffCommentMutation(base, [edited], [note({ body: 'other finding' })])).toEqual([
      edited
    ])
  })

  it('drops a sent mark that describes the text before the edit', () => {
    const base = [note()]
    const markedElsewhere = [note({ sentAt: 4 })]
    const [merged] = mergeDiffCommentMutation(base, markedElsewhere, [
      note({ body: 'edited', updatedAt: 5 })
    ])
    expect(merged.body).toBe('edited')
    expect(merged.sentAt).toBeUndefined()
  })

  it('keeps a sent mark set elsewhere when the writer changed neither text nor delivery', () => {
    const base = [note()]
    const [merged] = mergeDiffCommentMutation(
      base,
      [note({ sentAt: 4 })],
      [note({ scope: 'branch' })]
    )
    expect(merged.scope).toBe('branch')
    expect(merged.sentAt).toBe(4)
  })

  it('keeps a person’s edit of a note another writer removed meanwhile', () => {
    const edited = note({ body: 'my words', updatedAt: 5 })
    expect(mergeDiffCommentMutation([note()], [], [edited])).toEqual([edited])
    expect(mergeDiffCommentMutation([note()], [], [note({ scope: 'branch' })])).toEqual([])
  })

  it('keeps each stored review tag for a writer who does not own the notes', () => {
    const tag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'blocker',
      title: 't'
    } as const
    const forged = { ...tag, runId: 'forged' }
    const stored = [note({ aiReview: tag })]
    const written = applyDiffCommentWrite(stored, {
      diffComments: [note({ body: 'edited' }), note({ id: 'new', aiReview: forged })],
      keepStoredReviewTags: true
    })
    expect(written).toEqual([note({ body: 'edited', aiReview: tag }), note({ id: 'new' })])
  })

  it('drops a joined contribution from a kept note once it moved to its own note', () => {
    const tag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'blocker',
      title: 't'
    } as const
    const joined = {
      reviewerId: 'y',
      reviewerLabel: 'Y',
      severity: 'nit',
      title: 'u',
      body: 'b'
    } as const
    const base = [note({ aiReview: { ...tag, also: [joined] } })]
    const promoted = note({ id: 'n:y', aiReview: { ...tag, reviewerId: 'y', title: 'u' } })
    const edited = note({ body: 'my words', updatedAt: 5, aiReview: { ...tag, also: [joined] } })
    expect(mergeDiffCommentMutation(base, [promoted], [edited])).toEqual([
      promoted,
      note({ body: 'my words', updatedAt: 5, aiReview: { ...tag, also: undefined } })
    ])
  })
})

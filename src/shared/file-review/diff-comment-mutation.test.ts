import { describe, expect, it } from 'vitest'
import { applyDiffCommentWrite, mergeDiffCommentMutation } from './diff-comment-mutation'
import type { DiffComment } from './diff-comment-types'
import type { AiReviewNoteTag } from '../ai-review/ai-review-types'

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

  it('keeps a note marked sent after a stale writer read it unsent', () => {
    const sent = note({ sentAt: 4 })
    expect(mergeDiffCommentMutation([note()], [sent], [])).toEqual([sent])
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

  it('keeps unsent a teammate’s sent mark on a note a reviewer joined after capture', () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const joined = {
      reviewerId: 'y',
      reviewerLabel: 'Y',
      severity: 'nit' as const,
      title: 'u',
      body: 'b'
    }
    const stored = note({ aiReview: { ...tag, also: [joined] } })
    const [left] = applyDiffCommentWrite([stored], {
      diffComments: [note({ aiReview: tag, sentAt: 5 })],
      diffCommentsBase: [note({ aiReview: tag })],
      keepStoredReviewTags: true
    })!
    expect([left.sentAt, left.aiReview?.also]).toEqual([undefined, [joined]])
  })

  it('removes only the delivered finding from a note a reviewer joined after capture', () => {
    const tag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    } as const
    const captured = note({ aiReview: tag })
    const joined = note({
      aiReview: {
        ...tag,
        also: [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit', title: 'u', body: 'b' }]
      }
    })
    const write = { deliveredDiffCommentSnapshots: [captured] }
    const [left, ...rest] = applyDiffCommentWrite([joined], write)!
    expect(rest).toEqual([])
    expect([left.body, left.aiReview?.reviewerId, left.aiReview?.also]).toEqual([
      'b',
      'y',
      undefined
    ])
    expect(applyDiffCommentWrite([captured], write)).toEqual([])
    // Another run's revision of the finding was never sent, so it stays whole.
    const rerun = { ...joined, aiReview: { ...joined.aiReview!, runId: 'r2' } }
    expect(applyDiffCommentWrite([rerun], write)).toEqual([rerun])
  })

  it('drops a delivered joined finding but keeps a person’s later edit of the note', () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't',
      also: [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit', title: 'u', body: 'b' }]
    }
    const delivered = note({ aiReview: tag })
    const edited = note({ body: 'my words', updatedAt: 5, aiReview: tag })
    const [left, ...rest] = applyDiffCommentWrite([edited], {
      deliveredDiffCommentSnapshots: [delivered]
    })!
    expect(rest).toEqual([])
    expect([left.body, left.aiReview?.reviewerId, left.aiReview?.also]).toEqual([
      'my words',
      'x',
      undefined
    ])
  })

  it('keeps a finding joined on the host while a writer removed another from its base', () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const b = {
      reviewerId: 'y',
      reviewerLabel: 'Y',
      severity: 'nit',
      title: 'u',
      body: 'b'
    } as const
    const c = {
      reviewerId: 'z',
      reviewerLabel: 'Z',
      severity: 'nit',
      title: 'v',
      body: 'c'
    } as const
    const base = [note({ aiReview: { ...tag, also: [b] } })]
    const host = [note({ aiReview: { ...tag, also: [b, c] } })]
    const requested = [note({ body: 'my words', updatedAt: 5, aiReview: tag })]
    const [merged, ...rest] = mergeDiffCommentMutation(base, host, requested)
    expect(rest).toEqual([])
    expect([merged.body, merged.aiReview?.also]).toEqual(['my words', [c]])
  })

  it('keeps a finding withdrawn on the host out of a writer’s replaced tag', () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const joined = (reviewerId: string) =>
      ({
        reviewerId,
        reviewerLabel: reviewerId,
        severity: 'nit',
        title: 'u',
        body: reviewerId
      }) as const
    const base = [note({ aiReview: { ...tag, also: [joined('y'), joined('z')] } })]
    const host = [note({ aiReview: { ...tag, also: [joined('z')] } })]
    const requested = [
      note({ body: 'my words', updatedAt: 5, aiReview: { ...tag, also: [joined('y')] } })
    ]
    const [merged] = mergeDiffCommentMutation(base, host, requested)
    expect([merged.body, merged.aiReview]).toEqual(['my words', tag])
  })

  it('keeps only the host’s rerun of a reviewer a writer’s stale tag still carries', () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const run = (runId: string) =>
      ({
        reviewerId: 'y',
        reviewerLabel: 'Y',
        severity: 'nit',
        title: 'u',
        body: 'b',
        runId
      }) as const
    const other = { ...run('r'), reviewerId: 'z', reviewerLabel: 'Z' }
    const base = [note({ aiReview: { ...tag, also: [run('r1'), other] } })]
    const host = [note({ aiReview: { ...tag, also: [run('r2'), other] } })]
    const requested = [note({ aiReview: { ...tag, also: [run('r1')] } })]
    const [merged] = mergeDiffCommentMutation(base, host, requested)
    expect(merged.aiReview?.also).toEqual([run('r2')])
  })

  it('keeps no finding twice when a changed source stays next to its successor', () => {
    const joined = (reviewerId: string) => ({
      reviewerId,
      reviewerLabel: reviewerId,
      severity: 'nit' as const,
      title: reviewerId,
      body: reviewerId,
      runId: 'r',
      lineNumber: 3
    })
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const base = [note({ aiReview: { ...tag, also: [joined('y'), joined('z')] } })]
    const successor = note({
      id: 'n:1',
      body: 'y',
      aiReview: {
        ...tag,
        reviewerId: 'y',
        title: 'y',
        also: [joined('z')],
        handOver: { root: 'n', from: 'n', count: 1, reviewerIds: ['y'] }
      }
    })
    // The host's copy changed meanwhile, so its source stays beside the phone's successor.
    const changed = note({ aiReview: { ...base[0].aiReview!, title: 'rerun' } })
    const merged = mergeDiffCommentMutation(base, [changed], [successor])
    expect(merged.map((n) => [n.id, n.aiReview?.also?.map((e) => e.reviewerId)])).toEqual([
      ['n', undefined],
      ['n:1', ['z']]
    ])
  })

  it('hands over the joined findings of a note an older phone removed with a tagless base', () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't',
      also: [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit', title: 'u', body: 'b' }]
    }
    const [left, ...rest] = mergeDiffCommentMutation([note()], [note({ aiReview: tag })], [])
    expect([rest, left.id, left.body, left.aiReview?.reviewerId]).toEqual([[], 'n:1', 'b', 'y'])
    expect(
      mergeDiffCommentMutation([note()], [note({ aiReview: { ...tag, also: [] } })], [])
    ).toEqual([])
  })

  it('gives each note of one chain a tagless removal hands over its own successor id', () => {
    const joined = (reviewerId: string) => ({
      reviewerId,
      reviewerLabel: reviewerId,
      severity: 'nit' as const,
      title: reviewerId,
      body: reviewerId
    })
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const source = note({ aiReview: { ...tag, also: [joined('w')] } })
    const successor = note({
      id: 'n:1',
      body: 'y',
      aiReview: {
        ...tag,
        reviewerId: 'y',
        title: 'y',
        also: [joined('z')],
        handOver: { root: 'n', from: 'n', count: 1, reviewerIds: ['y'] }
      }
    })
    const merged = mergeDiffCommentMutation([note(), note({ id: 'n:1' })], [source, successor], [])
    expect(merged.map((n) => [n.id, n.aiReview?.reviewerId])).toEqual([
      ['n:2', 'w'],
      ['n:3', 'z']
    ])
  })

  it('keeps the host’s tag on a successor a teammate’s tagless removal hands over', () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't',
      also: [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit', title: 'u', body: 'b' }]
    }
    const forged = { ...tag, reviewerId: 'forged', also: undefined }
    const written = applyDiffCommentWrite([note({ aiReview: tag })], {
      diffComments: [note({ id: 'n:1', body: 'mine', aiReview: forged })],
      diffCommentsBase: [note()],
      keepStoredReviewTags: true
    })!
    expect(written.map((n) => [n.id, n.aiReview?.reviewerId])).toEqual([
      ['n:2', 'y'],
      ['n:1', undefined]
    ])
  })

  it('marks sent only the own finding of a note an older phone marked by id', () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't',
      also: [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'blocker', title: 'u', body: 'b' }]
    }
    const merged = mergeDiffCommentMutation(
      [note()],
      [note({ aiReview: tag })],
      [note({ sentAt: 5 })]
    )
    expect(merged.map((n) => [n.id, n.sentAt, n.aiReview?.reviewerId, n.aiReview?.also])).toEqual([
      ['n', 5, 'x', undefined],
      ['n:1', undefined, 'y', undefined]
    ])
    expect(merged[0].aiReview?.severity).toBe('nit')
  })
})

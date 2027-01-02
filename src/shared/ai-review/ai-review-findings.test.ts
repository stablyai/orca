import { describe, expect, it } from 'vitest'
import type { DiffComment } from '../file-review/diff-comment-types'
import {
  applyDiffCommentWrite,
  mergeDiffCommentMutation
} from '../file-review/diff-comment-mutation'
import { DiffCommentSchema } from '../file-review/diff-comment-schema'
import { parseAiReviewOutput } from './ai-review-findings-parser'
import { applyReviewerFindings, findingToNote } from '../file-review/ai-review-note-merge'
import type { AiReviewFinding } from './ai-review-types'

let nextId = 0
function note(reviewerId: string, finding: Partial<AiReviewFinding> = {}): DiffComment {
  return findingToNote(
    {
      filePath: 'src/a.ts',
      lineNumber: 10,
      severity: 'should-fix',
      title: `${reviewerId} title`,
      body: `${reviewerId} body`,
      ...finding
    },
    {
      worktreeId: 'w',
      runId: 'r',
      reviewerId,
      reviewerLabel: reviewerId.toUpperCase(),
      scope: 'unstaged',
      now: 1,
      makeId: () => `n${nextId++}`
    }
  )
}

describe('parseAiReviewOutput', () => {
  it('reads fenced JSON and keeps every unreadable part as the general note', () => {
    const parsed = parseAiReviewOutput(
      'Here you go:\n```json\n[{"file":"./src/a.ts","line":4,"endLine":6,"severity":"high","title":"Null deref","body":"x may be null"},{"line":3}]\n```'
    )
    expect(parsed.findings).toEqual([
      {
        filePath: 'src/a.ts',
        startLine: 4,
        lineNumber: 6,
        severity: 'blocker',
        title: 'Null deref',
        body: 'x may be null'
      }
    ])
    expect(parsed.generalNote).toContain('"line": 3')
    expect(parseAiReviewOutput('LGTM, nothing to flag.')).toEqual({
      findings: [],
      generalNote: 'LGTM, nothing to flag.'
    })
    expect(parseAiReviewOutput('[]')).toEqual({ findings: [] })
  })
})

describe('applyReviewerFindings', () => {
  it('replaces only the reviewer’s open findings of the same kind and merges overlapping lines across reviewers', () => {
    const sent = { ...note('claude', { lineNumber: 50 }), sentAt: 5 }
    const userNote: DiffComment = { ...note('x'), aiReview: undefined, id: 'user' }
    const first = applyReviewerFindings(
      [sent, userNote],
      'claude',
      [note('claude', { severity: 'nit' })],
      'uncommitted'
    )
    const merged = applyReviewerFindings(
      first,
      'codex',
      [note('codex', { startLine: 9, lineNumber: 12, severity: 'blocker' })],
      'uncommitted'
    )

    const open = merged.filter((entry) => entry.aiReview && !entry.sentAt)
    expect(open).toHaveLength(1)
    expect(open[0].aiReview?.reviewerId).toBe('claude')
    expect(open[0].aiReview?.severity).toBe('blocker')
    expect(open[0].aiReview?.also?.map((entry) => entry.reviewerId)).toEqual(['codex'])

    // Branch and snapshot reviews by claude leave its uncommitted-review findings alone.
    expect(applyReviewerFindings(merged, 'claude', [], 'branch')).toEqual(merged)
    expect(applyReviewerFindings(merged, 'claude', [], 'snapshot')).toEqual(merged)
    // A codex re-run with nothing to say gives claude back its own severity.
    const codexGone = applyReviewerFindings(merged, 'codex', [], 'uncommitted')
    expect(codexGone.find((entry) => entry.aiReview && !entry.sentAt)?.aiReview?.severity).toBe(
      'nit'
    )
    // A claude re-run with nothing to say hands the shared note to codex, with codex's own lines.
    const rerun = applyReviewerFindings(merged, 'claude', [], 'uncommitted')
    expect(rerun.map((entry) => entry.id)).toEqual(expect.arrayContaining([sent.id, 'user']))
    const handedOver = rerun.find((entry) => entry.aiReview && !entry.sentAt)
    expect(handedOver?.aiReview?.reviewerId).toBe('codex')
    expect(handedOver?.body).toBe('codex body')
    expect(handedOver?.aiReview?.also).toBeUndefined()
    expect([handedOver?.startLine, handedOver?.lineNumber]).toEqual([9, 12])
    expect(handedOver?.aiReview?.severity).toBe('blocker')
    expect(rerun).toHaveLength(3)
  })
})

describe('user edits to a finding', () => {
  it('survive a rerun of its reviewer and a reviewer write that raced the edit', () => {
    const claude = note('claude')
    const edited = { ...claude, body: 'my words', updatedAt: 2 }
    const rerun = applyReviewerFindings([edited], 'claude', [], 'uncommitted')
    expect(rerun).toEqual([edited])

    // Codex joined the note from a list read before the user's edit landed.
    const joined = applyReviewerFindings([claude], 'codex', [note('codex')], 'uncommitted')
    const [written] = mergeDiffCommentMutation([claude], [edited], joined)
    expect(written.body).toBe('my words')
    expect(written.aiReview?.also?.map((entry) => entry.reviewerId)).toEqual(['codex'])

    // A codex rerun with nothing to say leaves the edited note with its own words and severity.
    const [left] = applyReviewerFindings([written], 'codex', [], 'uncommitted')
    expect(left).toMatchObject({ body: 'my words', updatedAt: 2 })
    expect(left.aiReview).toMatchObject({ severity: 'should-fix', also: undefined })
  })

  it('stay on the finding the user opened when a rerun hands that note to another reviewer', () => {
    const [shared] = applyReviewerFindings(
      [note('claude')],
      'codex',
      [note('codex')],
      'uncommitted'
    )
    const handedOver = applyReviewerFindings([shared], 'claude', [], 'uncommitted')
    const edited = { ...shared, body: 'my words', updatedAt: 2 }
    const written = mergeDiffCommentMutation([shared], handedOver, [edited])
    const mine = written.find((entry) => entry.body === 'my words')
    expect(mine?.aiReview?.reviewerId).toBe('claude')
    expect(written.some((entry) => entry.body === 'codex body')).toBe(true)
  })
})

describe('a person’s stale edit of a note whose joined findings were handed over', () => {
  it('drops only contributions a tagged note took over, through nested hand-overs and ids with colons', () => {
    const x = note('x', { severity: 'nit' })
    const joined = applyReviewerFindings(
      applyReviewerFindings(
        [x],
        'custom:y',
        [note('custom:y', { severity: 'blocker' })],
        'uncommitted'
      ),
      'codex',
      [note('codex')],
      'uncommitted'
    )
    const handedOver = applyReviewerFindings(
      applyReviewerFindings(joined, 'x', [], 'uncommitted'),
      'custom:y',
      [],
      'uncommitted'
    )
    expect(handedOver.map((n) => n.aiReview?.reviewerId)).toEqual(['codex'])
    const edited = { ...joined[0], body: 'my words', updatedAt: 5 }
    const [, restored] = mergeDiffCommentMutation(joined, handedOver, [edited])
    expect(restored.body).toBe('my words')
    expect(restored.aiReview).toMatchObject({ reviewerId: 'x', severity: 'nit', also: undefined })
    // An untagged note whose id only looks like a hand-over proves nothing.
    const lookalike = { ...x, id: `${x.id}:codex`, aiReview: undefined }
    const [kept] = mergeDiffCommentMutation(joined, [joined[0], lookalike], [edited])
    expect(kept.aiReview?.also).toHaveLength(2)
  })

  it('keeps the hand-over record and note id bounded while two reviewers keep alternating', () => {
    let notes = applyReviewerFindings([note('x')], 'y', [note('y')], 'uncommitted')
    for (let round = 0; round < 70; round++) {
      const leaving = notes[0].aiReview!.reviewerId
      notes = applyReviewerFindings(notes, leaving, [note(leaving)], 'uncommitted')
    }
    expect(notes).toHaveLength(1)
    expect(DiffCommentSchema.safeParse(notes[0]).success).toBe(true)
    expect(notes[0].id.length).toBeLessThan(16)
    expect(notes[0].aiReview?.handOver?.reviewerIds).toHaveLength(2)
  })

  it('keeps the handed-over note when another note holds its successor id', () => {
    const joined = applyReviewerFindings([note('x')], 'y', [note('y')], 'uncommitted')
    const successorId = `${joined[0].id}:1`
    const ordinary: DiffComment = { ...note('person'), aiReview: undefined, id: successorId }
    // Stored by another writer while this one promoted y under the same id.
    const next = applyReviewerFindings(joined, 'x', [], 'uncommitted')
    expect(next[0].id).toBe(successorId)
    const merged = mergeDiffCommentMutation(joined, [...joined, ordinary], next)
    expect(merged).toEqual([joined[0], ordinary])
    // A writer that already sees that note picks a free id instead.
    const promoted = applyReviewerFindings([...joined, ordinary], 'x', [], 'uncommitted')
    expect(promoted.map((n) => n.id)).toEqual([`${joined[0].id}:2`, successorId])
  })
})

describe('a joined finding around delivery', () => {
  const shared = () => applyReviewerFindings([note('x')], 'y', [note('y')], 'uncommitted')

  it('survives a stale removal of the note it joined', () => {
    const unjoined = note('x')
    const joined = applyReviewerFindings([unjoined], 'y', [note('y')], 'uncommitted')
    expect(mergeDiffCommentMutation([unjoined], joined, [])).toEqual(joined)
  })

  it('stays when an older client without tags reports the note delivered', () => {
    const [both] = shared()
    const { aiReview: _tag, ...untagged } = both
    const [left] = applyDiffCommentWrite([both], { deliveredDiffCommentSnapshots: [untagged] })!
    expect(left.aiReview).toMatchObject({ reviewerId: 'y', also: undefined })
  })

  it('is not handed over from a note marked sent meanwhile', () => {
    const before = shared()
    const sent = [{ ...before[0], sentAt: 5 }]
    const handedOver = applyReviewerFindings(before, 'x', [], 'uncommitted')
    expect(mergeDiffCommentMutation(before, sent, handedOver)).toEqual(sent)
  })

  it('stays unsent when a person edited the note an older client reports delivered', () => {
    const [both] = shared()
    const edited = { ...both, body: 'my words', updatedAt: 2 }
    const { aiReview: _tag, ...untagged } = edited
    const [left] = applyDiffCommentWrite([edited], { deliveredDiffCommentSnapshots: [untagged] })!
    expect(left.body).toBe('y body')
    expect([left.updatedAt, left.sentAt]).toEqual([undefined, undefined])
    expect(left.aiReview).toMatchObject({ reviewerId: 'y' })
  })

  it('leaves with the delivered note after a rerun handed it over before the cleanup', () => {
    const [sent] = shared()
    const [handedOver] = applyReviewerFindings([sent], 'x', [], 'uncommitted')
    const write = { deliveredDiffCommentSnapshots: [sent] }
    expect(applyDiffCommentWrite([handedOver], write)).toEqual([])
    const z = alsoFrom(note('z'))
    const joinedLater = { ...handedOver, aiReview: { ...handedOver.aiReview!, also: [z] } }
    const [left] = applyDiffCommentWrite([joinedLater], write)!
    expect(left.aiReview?.reviewerId).toBe('z')
  })

  it('keeps a newer finding with the same text that the agent never received', () => {
    const [sent] = shared()
    const [handedOver] = applyReviewerFindings([sent], 'x', [], 'uncommitted')
    const write = { deliveredDiffCommentSnapshots: [sent] }
    const laterRun = { ...handedOver, aiReview: { ...handedOver.aiReview!, runId: 'r2' } }
    expect(applyDiffCommentWrite([laterRun], write)).toEqual([laterRun])
    const otherLine = { ...handedOver, lineNumber: 40 }
    expect(applyDiffCommentWrite([otherLine], write)).toEqual([otherLine])
  })
})

function alsoFrom(finding: DiffComment) {
  const tag = finding.aiReview!
  return {
    reviewerId: tag.reviewerId,
    reviewerLabel: tag.reviewerLabel,
    severity: tag.severity,
    title: tag.title,
    body: finding.body
  }
}

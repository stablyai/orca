import { expect, it } from 'vitest'
import { DiffCommentSchema } from './diff-comment-schema'
import { applyDiffCommentWrite } from './diff-comment-mutation'
import { formatDiffComments } from './diff-comments-format'

it('retains a source-file note and its captured text through concurrent metadata writes and delivery', () => {
  const note = DiffCommentSchema.parse({
    id: 'source-note',
    worktreeId: 'workspace',
    filePath: 'src/legacy.ts',
    source: 'file',
    startLine: 3,
    lineNumber: 5,
    selectedText: 'const token = read()\r\nreturn token',
    body: 'Handle "missing" input.\nKeep the old format.',
    createdAt: 1,
    side: 'modified'
  })
  const concurrent = { ...note, id: 'other-note', filePath: 'src/other.ts' }
  const persisted = applyDiffCommentWrite([concurrent], {
    diffCommentsBase: [],
    diffComments: [note]
  })
  expect(persisted).toEqual([concurrent, note])
  const restored = DiffCommentSchema.parse(JSON.parse(JSON.stringify(persisted?.[1])))
  expect(formatDiffComments([restored])).toBe(
    'File: src/legacy.ts\nSource: file\nLines: 3-5\nExcerpt:\n> const token = read()\n> return token\nUser comment: "Handle \\"missing\\" input.\\nKeep the old format."'
  )
  const edited = { ...restored, body: 'New feedback', updatedAt: 2 }
  const legacyView = { ...restored, source: 'diff' as const }
  expect(
    applyDiffCommentWrite([restored], {
      diffCommentsBase: [legacyView],
      diffComments: [{ ...legacyView, body: 'New feedback', updatedAt: 2 }]
    })
  ).toEqual([edited])
  const markSent = { diffCommentsBase: [restored], diffComments: [{ ...restored, sentAt: 3 }] }
  expect(applyDiffCommentWrite([restored], markSent)).toEqual([{ ...restored, sentAt: 3 }])
  expect(applyDiffCommentWrite([edited], markSent)).toEqual([edited])
  expect(
    applyDiffCommentWrite([concurrent, edited], { deliveredDiffCommentSnapshots: [restored] })
  ).toEqual([concurrent, edited])
  expect(
    applyDiffCommentWrite([concurrent, restored], { deliveredDiffCommentSnapshots: [restored] })
  ).toEqual([concurrent])
})

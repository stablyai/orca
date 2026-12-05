import { matchesDeliveredDiffComment, type DiffCommentBaseMutation } from './diff-comment-mutation'
import type { DiffComment } from './diff-comment-types'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import {
  hasAmbiguousTouchedIds,
  snapshotWithinBudget,
  touchedNoteIds,
  verdictFor,
  type FolderDiffCommentMergeRequest,
  type FolderDiffCommentReceipt
} from './folder-diff-comment-merge'

/** What the operation needs from a host's store; local IPC and the paired runtime each supply one. */
export type FolderDiffCommentMergeHost = {
  /** Every stored row, hidden ones included, so a duplicate id is never missed. */
  rows: () => readonly FolderWorkspace[]
  /** The rows this host shows clients; a hidden row is never written through this operation. */
  visibleRows: () => readonly FolderWorkspace[]
  /** Throws when a guard (such as a WSL move) refuses a note write to this row. */
  assertWritable: (row: FolderWorkspace) => void
  update: (
    folderWorkspaceId: string,
    updates: DiffCommentBaseMutation & { diffComments?: DiffComment[] }
  ) => FolderWorkspace | null
  notify: () => void
}

/**
 * Applies one merge-only note change, or reads the notes, and answers with a receipt captured in
 * the same synchronous step: nothing can change the row between the checks, the write and the
 * verdict. Every refusal happens before the row is touched.
 */
export function mergeFolderDiffCommentsOnHost(
  host: FolderDiffCommentMergeHost,
  request: FolderDiffCommentMergeRequest
): FolderDiffCommentReceipt {
  const { requestId, folderWorkspaceId } = request
  const refuse = (outcome: Exclude<FolderDiffCommentReceipt['outcome'], 'applied' | 'read'>) =>
    ({ outcome, requestId, folderWorkspaceId }) as const
  const matches = host.rows().filter((row) => row.id === folderWorkspaceId)
  if (matches.length > 1) {
    return refuse('duplicate_row')
  }
  const row = matches[0]
  if (!row || !host.visibleRows().some((visible) => visible.id === folderWorkspaceId)) {
    return refuse('not_found')
  }
  if (row.createdAt !== request.expectedCreatedAt) {
    return refuse('incarnation_changed')
  }
  const stored = row.diffComments ?? []
  if (hasAmbiguousTouchedIds(request, stored)) {
    return refuse('ambiguous_note_ids')
  }
  const ids = touchedNoteIds(request)
  if (request.mode === 'read') {
    return {
      outcome: 'read',
      requestId,
      folderWorkspaceId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      verdict: verdictFor(stored, ids),
      snapshot: snapshotWithinBudget(stored)
    }
  }
  try {
    host.assertWritable(row)
  } catch {
    return refuse('refused')
  }
  if (request.mode === 'clear-delivered') {
    const snapshots = request.deliveredDiffCommentSnapshots ?? []
    const expected = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]))
    if (expected.size !== snapshots.length || expected.size === 0) {
      return refuse('ambiguous_note_ids')
    }
    const seen = new Set<string>()
    const removedDeliveredIds: string[] = []
    for (const note of stored) {
      const snapshot = expected.get(note.id)
      if (!snapshot) {
        continue
      }
      if (seen.has(note.id)) {
        return refuse('ambiguous_note_ids')
      }
      seen.add(note.id)
      if (matchesDeliveredDiffComment(note, snapshot)) {
        removedDeliveredIds.push(note.id)
      }
    }
    const updated = removedDeliveredIds.length
      ? host.update(folderWorkspaceId, { deliveredDiffCommentSnapshots: snapshots })
      : row
    if (!updated) {
      return refuse('not_found')
    }
    const notes = updated.diffComments ?? []
    const receipt: FolderDiffCommentReceipt = {
      outcome: 'applied',
      requestId,
      folderWorkspaceId,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
      verdict: verdictFor(notes, [...expected.keys()]),
      removedDeliveredIds,
      snapshot: snapshotWithinBudget(notes)
    }
    if (removedDeliveredIds.length) {
      host.notify()
    }
    return receipt
  }
  const storedIds = new Set(stored.map((note) => note.id))
  const updated = host.update(folderWorkspaceId, {
    diffComments: request.diffComments,
    diffCommentsBase: request.diffCommentsBase
  })
  if (!updated) {
    return refuse('not_found')
  }
  const notes = updated.diffComments ?? []
  const receipt: FolderDiffCommentReceipt = {
    outcome: 'applied',
    requestId,
    folderWorkspaceId,
    createdAt: updated.createdAt,
    updatedAt: updated.updatedAt,
    verdict: verdictFor(notes, ids),
    added: ids.filter((id) => !storedIds.has(id) && notes.some((note) => note.id === id)),
    snapshot: snapshotWithinBudget(notes)
  }
  host.notify()
  return receipt
}

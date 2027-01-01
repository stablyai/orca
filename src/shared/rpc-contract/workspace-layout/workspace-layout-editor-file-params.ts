import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { EditorTabView } from '../../editor/views/editor-tab-view-types'
import { isPlainRecord } from '../../validation/plain-record'
import { ownedEditorSshExecutionHostId } from '../../workspace-session/workspace-session-pane-ownership'

const sshExecutionHostIdSchema = z
  .string()
  .trim()
  .transform((value) => ownedEditorSshExecutionHostId(value))
  .refine((value): value is `ssh:${string}` => value !== undefined, 'Expected ssh executionHostId')

function baseEditorFileFields() {
  return {
    filePath: z.string().min(1),
    relativePath: z.string(),
    language: z.string(),
    runtimeEnvironmentId: z.string().nullable().optional(),
    externalSshTargetId: z.string().min(1).optional(),
    executionHostId: sshExecutionHostIdSchema.optional(),
    readOnly: z.literal(true).optional()
  }
}

/** An edit-mode file's restorable record, as the window saves it. */
export const EditorFileRecord = lazyZodSchema(() =>
  z.object({
    ...baseEditorFileFields(),
    liveTail: z.literal(true).optional(),
    isUntitled: z.literal(true).optional(),
    deleteUntouchedOnClose: z.boolean().optional()
  })
)

const EDITOR_VIEW_MODES: ReadonlySet<unknown> = new Set<EditorTabView['mode']>([
  'edit',
  'diff',
  'markdown-preview',
  'conflict-review',
  'check-details',
  'git-graph',
  'pull-request'
])

function isEditorTabView(value: unknown): value is EditorTabView {
  return (
    isPlainRecord(value) &&
    EDITOR_VIEW_MODES.has(value.mode) &&
    (value.mode !== 'edit' || value.conflict === undefined || isPlainRecord(value.conflict))
  )
}

/** What a non-plain editor tab shows, with its file's facts; main keeps it in memory only. */
export const EditorViewRecord = lazyZodSchema(() =>
  z.object({
    view: z.custom<EditorTabView>(isEditorTabView, 'Invalid editor tab view'),
    file: z.object({
      ...baseEditorFileFields(),
      // Why: a folder workspace shows its child repos' files; without it the file loses its repo.
      worktreeId: z.string().min(1).optional()
    })
  })
)

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { EditorTabView } from '../../editor/views/editor-tab-view-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../workspace-layout/layout-owner-switch'

function baseEditorFileFields() {
  return {
    filePath: z.string().min(1),
    relativePath: z.string(),
    language: z.string(),
    runtimeEnvironmentId: z.string().nullable().optional(),
    externalSshTargetId: z.string().min(1).optional(),
    readOnly: z.literal(true).optional()
  }
}

/** An edit-mode file's restorable record, as the window saves it. */
export const EditorFileRecord = lazyZodSchema(() =>
  ORCA_LAYOUT_OWNER_IS_MAIN
    ? z.object({
        ...baseEditorFileFields(),
        liveTail: z.literal(true).optional(),
        isUntitled: z.literal(true).optional(),
        deleteUntouchedOnClose: z.boolean().optional()
      })
    : z.object({
        ...baseEditorFileFields(),
        liveTail: z.literal(true).optional()
      })
)

const EDITOR_VIEW_MODES: ReadonlySet<unknown> = new Set<EditorTabView['mode']>([
  'edit',
  'diff',
  'markdown-preview',
  'conflict-review',
  'check-details',
  'git-graph'
])

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function isEditorTabView(value: unknown): value is EditorTabView {
  return (
    isRecord(value) &&
    EDITOR_VIEW_MODES.has(value.mode) &&
    (value.mode !== 'edit' || isRecord(value.conflict))
  )
}

/** What a non-plain editor tab shows, with its file's facts; main keeps it in memory only. */
export const EditorViewRecord = lazyZodSchema(() =>
  z.object({
    view: z.custom<EditorTabView>(isEditorTabView, 'Invalid editor tab view'),
    file: z.object(baseEditorFileFields())
  })
)

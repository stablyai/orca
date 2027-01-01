import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { ownedEditorSshExecutionHostId } from './workspace-session-pane-ownership'

const sshExecutionHostIdSchema = z
  .string()
  .trim()
  .transform((value) => ownedEditorSshExecutionHostId(value))
  .refine((value): value is `ssh:${string}` => value !== undefined, 'Expected ssh executionHostId')

const persistedEditorFileSchema = lazyZodSchema(() =>
  z.object({
    filePath: z.string(),
    relativePath: z.string(),
    worktreeId: z.string(),
    language: z.string(),
    isPreview: z.boolean().optional(),
    runtimeEnvironmentId: z.string().nullable().optional(),
    mirroredFromRuntimeSession: z.literal(true).optional(),
    externalSshTargetId: z.string().trim().min(1).optional(),
    executionHostId: sshExecutionHostIdSchema.optional(),
    dirtyDraftContent: z.string().optional(),
    lastKnownDiskSignature: z.string().optional(),
    fromProjectMove: z.literal(true).optional(),
    workspaceMissing: z.literal(true).optional(),
    readOnly: z.boolean().optional(),
    liveTail: z.boolean().optional(),
    isUntitled: z.boolean().optional(),
    deleteUntouchedOnClose: z.boolean().optional()
  })
)

export const persistedOpenFileSchema = lazyZodSchema(() =>
  persistedEditorFileSchema.extend({
    strandedDrafts: z.array(persistedEditorFileSchema).optional()
  })
)

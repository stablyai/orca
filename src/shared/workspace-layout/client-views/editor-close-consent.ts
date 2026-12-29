import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const editorCloseConsentSchema = lazyZodSchema(() =>
  z.object({
    pinConfirmed: z.boolean().optional(),
    discardUnsavedDraft: z.boolean().optional()
  })
)

export type EditorCloseConsent = z.infer<typeof editorCloseConsentSchema>

import * as z from 'zod'

/** The folder a window opens a tab into: one shown in the row it opened it from. */
export function openTabFolderField() {
  return z.object({ id: z.string().min(1) }).optional()
}

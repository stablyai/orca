import { z } from 'zod'
import { isTerminalLeafId } from '../../workspace-layout/stable-pane-id'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Agent-generated titles for many tabs, of any workspaces: main renames them in one write. */
export const RenameTabsCommand = lazyZodSchema(() =>
  z.object({
    type: z.literal('renameTabs'),
    kind: z.literal('generated'),
    renames: z
      .array(
        z.object({
          workspace: z.string().min(1),
          tabId: z.string().min(1),
          title: z.union([z.string(), z.null()]),
          generatedTitleLeafId: z.string().refine(isTerminalLeafId).optional(),
          replaceExisting: z.literal(true).optional()
        })
      )
      .min(1)
  })
)

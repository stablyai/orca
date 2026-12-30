import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { HIDEABLE_PANE_HEADER_BUTTONS } from '../../workspace-layout/pane-header-buttons'

/** What the pane was showing: the agent's terminal UI, or Orca's chat UI. */
const surfaceSchema = lazyZodSchema(() => z.enum(['terminal', 'chat']))

export const paneHeaderEventSchemas = {
  pane_header_hand_off_clicked: lazyZodSchema(() => z.object({ surface: surfaceSchema }).strict()),
  pane_header_button_visibility_changed: lazyZodSchema(() =>
    z
      .object({
        button: z.enum([...HIDEABLE_PANE_HEADER_BUTTONS, 'open_in_terminal']),
        shown: z.boolean(),
        surface: surfaceSchema
      })
      .strict()
  )
} as const

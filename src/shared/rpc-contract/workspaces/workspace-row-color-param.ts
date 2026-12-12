import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WORKSPACE_ROW_COLOR_PATTERN } from '../../workspace/appearance/workspace-row-color'

/** A sidebar row color, `#rrggbb`, or '' to clear it; a malformed color fails the request. */
export const OptionalWorkspaceRowColor = lazyZodSchema(() =>
  z.union([z.literal(''), z.string().regex(WORKSPACE_ROW_COLOR_PATTERN)]).optional()
)

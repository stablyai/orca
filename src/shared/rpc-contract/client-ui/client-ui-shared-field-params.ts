import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isFeatureTipSeenId } from '../../feature-education/feature-tips'
import {
  WORKTREE_CARD_PROPERTIES,
  normalizeWorktreeCardProperties
} from '../../worktree/row-display/card-properties'
import { isPluginPanelTabKey } from '../../plugins/frames/plugin-tab-key'
import {
  STATIC_RIGHT_SIDEBAR_TABS,
  type StaticRightSidebarTab
} from '../../ui-chrome/ui-chrome-types'
import { isFeatureInteractionId } from '../../feature-education/interactions/feature-interactions'

export const NullableString = lazyZodSchema(() => z.string().nullable())

export const StringArray = lazyZodSchema(() => z.array(z.string()))

export const FeatureTipIds = lazyZodSchema(() =>
  z.array(z.custom(isFeatureTipSeenId, { message: 'Unknown feature tip id' }))
)

export const UnknownRecord = lazyZodSchema(() => z.record(z.string(), z.unknown()))

export const UnknownRecordArray = lazyZodSchema(() => z.array(UnknownRecord))

// Derive from the shared union; drift previously omitted cli and rejected whole client payloads.
export const WorktreeCardPropertyParam = lazyZodSchema(() => z.enum(WORKTREE_CARD_PROPERTIES))

export const WorktreeCardProperties = lazyZodSchema(() =>
  z.array(WorktreeCardPropertyParam).transform((value) => normalizeWorktreeCardProperties(value))
)

// Plugin panels are open-ended `plugin:<publisher>.<id>/<panel>` keys, so the
// schema validates their shape rather than enumerating them.
export const RightSidebarTabParam = lazyZodSchema(() =>
  z.custom<StaticRightSidebarTab | `plugin:${string}`>(
    (value) =>
      typeof value === 'string' &&
      (STATIC_RIGHT_SIDEBAR_TABS.includes(value as StaticRightSidebarTab) ||
        isPluginPanelTabKey(value)),
    { message: 'Unknown right sidebar tab' }
  )
)

export const AgentActivityDisplayMode = lazyZodSchema(() => z.enum(['compact', 'full']))

export const WorkspaceStatusDefinition = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    label: z.string(),
    color: z.string().optional(),
    icon: z.string().optional()
  })
)

export const FeatureInteractionRecord = lazyZodSchema(() =>
  z
    .object({
      firstInteractedAt: z.number().finite().nonnegative(),
      interactionCount: z.number().int().positive().optional()
    })
    .strict()
)

export const FeatureInteractions = lazyZodSchema(() =>
  z.record(z.string(), FeatureInteractionRecord).superRefine((value, ctx) => {
    for (const id of Object.keys(value)) {
      if (!isFeatureInteractionId(id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Unknown feature interaction id: ${id}`,
          path: [id]
        })
      }
    }
  })
)

export const TopLevelViewSchema = lazyZodSchema(() =>
  z
    .enum([
      'terminal',
      'settings',
      'tasks',
      'activity',
      'automations',
      'space',
      'skills',
      'plugins',
      // Bot templates was a view before it became a dialog; an older peer can still send it.
      'botTemplates',
      'artifacts',
      'mobile'
    ])
    .transform((view) => (view === 'botTemplates' ? 'terminal' : view))
)

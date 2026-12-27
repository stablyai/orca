import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { ActivityMarkPatch } from '../../agent-status/activity-marks/activity-mark-patch'

export const AGENT_ACTIVITY_MARKS_METHOD = 'agentActivity.marks'
export const AGENT_ACTIVITY_MARK_METHOD = 'agentActivity.mark'
// About three maps of a host's live panes; a larger change is sent in parts.
export const AGENT_ACTIVITY_MARK_MAX_KEYS = 1500

const MarkChanges = lazyZodSchema(() =>
  z.record(z.string().min(1).max(512), z.number().finite().positive().nullable())
)

export const AgentActivityMarkParams = lazyZodSchema(() =>
  z
    .object({
      patch: z
        .object({
          acknowledgedAgentsByPaneKey: MarkChanges.optional(),
          activityClearedAtByPaneKey: MarkChanges.optional(),
          manuallyUnreadTurnsByPaneKey: MarkChanges.optional()
        })
        .strict()
    })
    .refine(
      ({ patch }) =>
        Object.values(patch).reduce(
          (count, changes) => count + Object.keys(changes ?? {}).length,
          0
        ) <= AGENT_ACTIVITY_MARK_MAX_KEYS,
      { message: 'too_many_marks' }
    )
)

export const AgentActivityMarksParams = lazyZodSchema(() =>
  z.object({
    epoch: z.string().max(64).optional(),
    sinceRevision: z.number().int().nonnegative().optional()
  })
)

/** Marks are keyed by this host's pane keys and stamped in its clock. */
export type AgentActivityMarksResult =
  | { epoch: string; revision: number; unchanged: true }
  | { epoch: string; revision: number; reset: boolean; marks: ActivityMarkPatch }

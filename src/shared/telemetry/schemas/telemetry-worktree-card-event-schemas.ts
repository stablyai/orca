import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const worktreeCardStyleSchema = lazyZodSchema(() => z.enum(['classic', 'new', 'v1', 'v2', 'tree']))
const worktreeCardsIntroFromStyleSchema = lazyZodSchema(() => z.enum(['classic', 'v1', 'v2']))

export const worktreeCardsIntroActionSchema = lazyZodSchema(() =>
  z
    .object({
      action: z.enum(['shown', 'flipped', 'kept', 'dismissed']),
      switch_position: worktreeCardStyleSchema,
      from_style: worktreeCardsIntroFromStyleSchema,
      display_interacted: z.boolean().optional(),
      folder_only: z.boolean().optional()
    })
    .strict()
)

export const worktreeCardStyleChangedSchema = lazyZodSchema(() =>
  z
    .object({
      style: worktreeCardStyleSchema,
      source: z.enum(['intro_note', 'options_menu', 'settings'])
    })
    .strict()
)

const sidebarView = lazyZodSchema(() => z.enum(['threads', 'workspaces', 'unified_off']))

export const sidebarChoiceContextSchema = lazyZodSchema(() =>
  z.discriminatedUnion('picker', [
    z
      .object({
        interacted: z.boolean(),
        picker: z.literal('view'),
        starting_view: z.enum(['threads', 'workspaces']),
        initial_view: sidebarView,
        outcome: z.enum(['completed', 'skipped', 'cancelled'])
      })
      .strict(),
    z
      .object({
        interacted: z.boolean(),
        picker: z.literal('card'),
        outcome: z.enum(['kept', 'dismissed']),
        folder_only: z.boolean(),
        initial_agent_statuses: z.boolean(),
        initial_branch_or_path: z.boolean(),
        initial_pull_requests: z.boolean().optional(),
        initial_issues: z.boolean().optional(),
        initial_ports: z.boolean(),
        initial_notes: z.boolean()
      })
      .strict()
  ])
)

export type SidebarChoiceContext = z.infer<typeof sidebarChoiceContextSchema>

export const sidebarChoiceSnapshotSchema = lazyZodSchema(() => {
  const observations = {
    phase: z.enum(['initial', 'day_one']),
    after_48h: z.boolean(),
    view: sidebarView
  }
  const [view, card] = sidebarChoiceContextSchema.options
  return z.discriminatedUnion('picker', [
    view.extend(observations),
    card.extend({
      ...observations,
      agent_statuses: z.boolean(),
      branch_or_path: z.boolean(),
      pull_requests: z.boolean().optional(),
      issues: z.boolean().optional(),
      ports: z.boolean(),
      notes: z.boolean()
    })
  ])
})

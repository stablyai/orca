import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { GITHUB_ISSUE_CLOSE_REASONS } from '../../work-items/issue-mutation-types'
import { OptionalPlainString, OptionalString } from '../rpc-param-primitives'

// Why: repo-selector and slug-addressed issue updates must accept the identical field set.
export const IssueUpdate = lazyZodSchema(() =>
  z.object({
    state: z.enum(['open', 'closed']).optional(),
    stateReason: z.enum(GITHUB_ISSUE_CLOSE_REASONS).optional(),
    duplicateOf: z.number().optional(),
    title: OptionalString,
    // Plain, not OptionalString: an empty body is a cleared description, not an absent one.
    body: OptionalPlainString,
    baseBody: z.string().optional(),
    unconfirmedBodies: z.array(z.string()).optional(),
    addLabels: z.array(z.string()).optional(),
    removeLabels: z.array(z.string()).optional(),
    addAssignees: z.array(z.string()).optional(),
    removeAssignees: z.array(z.string()).optional()
  })
)

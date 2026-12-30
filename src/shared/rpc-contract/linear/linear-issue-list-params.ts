import { z } from 'zod'
import { LINEAR_ISSUE_LIST_MAX_TEAM_IDS } from '../../linear/issue-attribute-filter'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalFiniteNumber, OptionalString } from '../rpc-param-primitives'
import { LinearIssueAttributeFilterSchema } from './linear-issue-attribute-filter-params'

export const LegacyListIssues = lazyZodSchema(() =>
  z
    .object({
      filter: z.enum(['assigned', 'created', 'all', 'completed', 'open']).optional(),
      teamIds: z.array(z.uuid()).max(LINEAR_ISSUE_LIST_MAX_TEAM_IDS).optional(),
      limit: OptionalFiniteNumber,
      workspaceId: OptionalString,
      attributeFilter: LinearIssueAttributeFilterSchema.optional()
    })
    .strict()
    .optional()
)

export const McpListIssues = lazyZodSchema(() =>
  z
    .object({
      team: OptionalString,
      cycle: OptionalString,
      label: OptionalString,
      limit: z.number().int().min(1).max(250).optional(),
      query: OptionalString,
      state: OptionalString,
      cursor: OptionalString,
      orderBy: z.enum(['createdAt', 'updatedAt']).optional(),
      project: OptionalString,
      release: OptionalString,
      assignee: OptionalString,
      delegate: OptionalString,
      parentId: OptionalString,
      priority: z.number().int().min(0).max(4).optional(),
      createdAt: OptionalString,
      updatedAt: OptionalString,
      includeArchived: z.boolean().optional(),
      relations: z.boolean().optional(),
      workspaceId: OptionalString
    })
    .strict()
)

export const ListIssues = lazyZodSchema(() => z.union([McpListIssues, LegacyListIssues]))

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalGhAccountExpectation, RepoSelector, SlugRepo } from './github-repo-target-params'
import { OptionalFiniteNumber, OptionalString, requiredString } from '../rpc-param-primitives'

export const WorkItemsList = lazyZodSchema(() =>
  RepoSelector.extend({
    limit: OptionalFiniteNumber,
    query: OptionalString,
    page: z.number().int().positive().optional(),
    noCache: z.boolean().optional()
  })
)

export const ViewerPullRequestsList = lazyZodSchema(() =>
  RepoSelector.extend({
    query: requiredString('Missing query'),
    limit: OptionalFiniteNumber,
    page: z.number().int().positive().optional(),
    noCache: z.boolean().optional()
  })
)

export const IssuesList = lazyZodSchema(() =>
  RepoSelector.extend({
    limit: OptionalFiniteNumber
  })
)

export const WorkItem = lazyZodSchema(() =>
  RepoSelector.extend({
    number: z.number().int().positive(),
    type: z.enum(['issue', 'pr']).optional()
  })
)

export const WorkItemByOwnerRepo = lazyZodSchema(() =>
  RepoSelector.extend({
    owner: requiredString('Missing owner'),
    ownerRepo: requiredString('Missing repo'),
    // Preserve Enterprise host through parsing for host-qualified gh requests.
    host: OptionalString,
    number: z.number().int().positive(),
    type: z.enum(['issue', 'pr']),
    // Older hosts strip it and answer with the full lookup.
    preview: z.boolean().optional()
  })
)

export const WorkItemDetails = lazyZodSchema(() =>
  WorkItem.extend({
    ownerRepo: SlugRepo.optional(),
    canonical: z.boolean().optional(),
    expectedGhAccount: OptionalGhAccountExpectation
  })
)

export const WorkItemsCount = lazyZodSchema(() =>
  RepoSelector.extend({
    query: OptionalString
  })
)

export const RateLimit = lazyZodSchema(() =>
  z.object({
    force: z.boolean().optional()
  })
)

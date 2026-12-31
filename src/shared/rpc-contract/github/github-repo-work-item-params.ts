import { z } from 'zod'
import { GITHUB_TASK_CACHE_STATES } from '../../github/work-items/github-task-cache-types'
import { GITHUB_WORK_ITEMS_BATCH_MAX } from '../../github/work-items/work-item-types'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalGhAccountExpectation, RepoSelector, SlugRepo } from './github-repo-target-params'
import {
  OptionalBoolean,
  OptionalFiniteNumber,
  OptionalString,
  requiredString
} from '../rpc-param-primitives'

export const WorkItemsList = lazyZodSchema(() =>
  RepoSelector.extend({
    limit: OptionalFiniteNumber,
    query: OptionalString,
    page: z.number().int().positive().optional(),
    noCache: z.boolean().optional(),
    skipExhausted: OptionalBoolean,
    /** A Tasks Refresh, search or single-repo open, which may start a stopped WSL distro; older hosts drop it. */
    wakeWslDistro: OptionalBoolean
  })
)

export const WorkItemsListBatch = lazyZodSchema(() =>
  RepoSelector.extend({
    limit: OptionalFiniteNumber,
    queries: z.array(z.string()).min(1).max(GITHUB_WORK_ITEMS_BATCH_MAX),
    page: z.number().int().positive().optional(),
    noCache: z.boolean().optional(),
    /** A Tasks Refresh, search or single-repo open, which may start a stopped WSL distro; older hosts drop it. */
    wakeWslDistro: OptionalBoolean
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
    preview: z.boolean().optional(),
    speculative: z.boolean().optional(),
    omitMergeSettings: z.boolean().optional()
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
    query: OptionalString,
    wakeWslDistro: OptionalBoolean
  })
)

export const RateLimit = lazyZodSchema(() =>
  z.object({
    force: z.boolean().optional()
  })
)

export const PrefetchGitHubTasks = lazyZodSchema(() =>
  z.object({
    repos: z.array(requiredString('Missing repo')).max(200).optional(),
    all: OptionalBoolean,
    state: z.enum(GITHUB_TASK_CACHE_STATES).optional(),
    limit: z.number().int().positive().max(500).optional(),
    forceRefresh: OptionalBoolean
  })
)

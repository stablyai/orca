import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalPositiveInt, requiredString } from '../rpc-param-primitives'
import { AzureDevOpsRepo } from '../azure-devops/azure-devops-repo-params'

/** Boards calls take the same repo selector as every Azure DevOps agent call. */
export const AzureBoardsRepo = AzureDevOpsRepo

export const AzureBoardsWorkItem = lazyZodSchema(() =>
  AzureBoardsRepo.extend({
    id: z.number().int().positive()
  })
)

export const AzureBoardsWorkItemComments = lazyZodSchema(() =>
  AzureBoardsWorkItem.extend({
    limit: OptionalPositiveInt
  })
)

export const AzureBoardsSearch = lazyZodSchema(() =>
  AzureBoardsRepo.extend({
    wiql: requiredString('Missing WIQL query'),
    limit: OptionalPositiveInt
  })
)

// Writes carry the caller's explicit confirmation, so no client changes a work item by default.
const confirmed = () => ({ confirm: z.literal(true) })

export const AzureBoardsWorkItemCommentAdd = lazyZodSchema(() =>
  AzureBoardsWorkItem.extend({
    ...confirmed(),
    text: requiredString('Missing comment text').pipe(z.string().max(10_000))
  })
)

// The revision the user saw in the preview; a newer one refuses the write.
const expectedRev = () => ({ expectedRev: z.number().int().positive().optional() })

export const AzureBoardsWorkItemStateSet = lazyZodSchema(() =>
  AzureBoardsWorkItem.extend({
    ...confirmed(),
    ...expectedRev(),
    state: requiredString('Missing state')
  })
)

export const AzureBoardsWorkItemAssigneeSet = lazyZodSchema(() =>
  AzureBoardsWorkItem.extend({
    ...confirmed(),
    ...expectedRev(),
    // An email or account name, `@me`, or null to unassign.
    assignee: z.string().trim().min(1).max(320).nullable()
  })
)

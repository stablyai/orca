import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'
import { AzureDevOpsRepo } from './azure-devops-repo-params'

export const AzureDevOpsPr = lazyZodSchema(() =>
  AzureDevOpsRepo.extend({
    id: z.number().int().positive()
  })
)

export const AzureDevOpsPrFiles = lazyZodSchema(() =>
  AzureDevOpsPr.extend({
    sinceIteration: z.number().int().min(0).optional()
  })
)

export const AzureDevOpsPrBranch = lazyZodSchema(() =>
  AzureDevOpsRepo.extend({
    branch: requiredString('Missing branch name')
  })
)

// Writes carry the caller's explicit confirmation, so no client posts by default.
const confirmed = () => ({ confirm: z.literal(true) })

export const AzureDevOpsPrComment = lazyZodSchema(() =>
  AzureDevOpsPr.extend({
    ...confirmed(),
    body: requiredString('Missing comment body').pipe(z.string().max(10_000)),
    threadId: z.number().int().positive().optional(),
    filePath: z.string().trim().min(1).max(1000).optional(),
    line: z.number().int().positive().optional()
  })
)

export const AzureDevOpsPrVote = lazyZodSchema(() =>
  AzureDevOpsPr.extend({
    ...confirmed(),
    vote: z.union([z.literal(10), z.literal(5), z.literal(0), z.literal(-5)])
  })
)

export const AzureDevOpsPrBuild = lazyZodSchema(() =>
  AzureDevOpsPr.extend({
    buildId: z.number().int().positive(),
    logs: z.boolean().optional(),
    tail: z.number().int().positive().max(1000).optional()
  })
)

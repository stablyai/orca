/** Local patch (item 188): Matter task-source RPC params. */
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalFiniteNumber, OptionalString, requiredString } from '../rpc-param-primitives'

export const MatterStatusParams = lazyZodSchema(() => z.object({}).optional())

export const MatterConnectParams = lazyZodSchema(() =>
  z.object({
    baseUrl: requiredString('Matter base URL is required'),
    token: requiredString('Matter personal access token is required')
  })
)

export const MatterClearParams = lazyZodSchema(() => z.object({}).optional())

export const MatterIssueListParams = lazyZodSchema(() =>
  z
    .object({
      projectId: OptionalString,
      search: OptionalString,
      limit: OptionalFiniteNumber,
      cursor: OptionalString
    })
    .optional()
)

export const MatterIssueParams = lazyZodSchema(() =>
  z.object({
    issueId: requiredString('Issue ID is required'),
    includeActivity: z.boolean().optional()
  })
)

export const MatterActivityParams = lazyZodSchema(() =>
  z.object({
    issueId: requiredString('Issue ID is required'),
    limit: OptionalFiniteNumber,
    beforeSeq: OptionalFiniteNumber
  })
)

export const MatterProjectListParams = lazyZodSchema(() => z.object({}).optional())

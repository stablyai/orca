/** Local patch (item 188): Matter task-source RPC params. */
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  ClientWriteId,
  OptionalFiniteNumber,
  OptionalPlainString,
  OptionalString,
  requiredNumber,
  requiredString
} from '../rpc-param-primitives'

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

export const MatterMemberListParams = lazyZodSchema(() => z.object({}).optional())

const StringListParam = lazyZodSchema(() => z.array(z.string()).optional())
const NullableStringParam = lazyZodSchema(() => z.string().nullable().optional())

export const MatterCreateIssueParams = lazyZodSchema(() =>
  z.object({
    title: requiredString('Title is required'),
    issueType: requiredString('Issue type is required'),
    projectId: OptionalString,
    md: OptionalPlainString,
    priority: NullableStringParam,
    areas: StringListParam,
    labels: StringListParam,
    assignees: StringListParam,
    clientWriteId: ClientWriteId.optional()
  })
)

export const MatterIssuePatchParams = lazyZodSchema(() =>
  z
    .object({
      title: OptionalString,
      issueType: OptionalString,
      priority: NullableStringParam,
      areas: StringListParam,
      labels: StringListParam,
      startDate: NullableStringParam,
      dueDate: NullableStringParam
    })
    .optional()
)

export const MatterUpdateIssueParams = lazyZodSchema(() =>
  z.object({
    issueId: requiredString('Issue ID is required'),
    baseRev: requiredNumber('Base revision is required'),
    patch: MatterIssuePatchParams,
    clientWriteId: ClientWriteId.optional()
  })
)

export const MatterUpdateContentParams = lazyZodSchema(() =>
  z.object({
    issueId: requiredString('Issue ID is required'),
    baseContentRev: requiredNumber('Base content revision is required'),
    md: z.unknown().transform((value) => (typeof value === 'string' ? value : '')),
    clientWriteId: ClientWriteId.optional()
  })
)

export const MatterSetStatusParams = lazyZodSchema(() =>
  z.object({
    issueId: requiredString('Issue ID is required'),
    baseRev: requiredNumber('Base revision is required'),
    status: requiredString('Status is required'),
    noDeliverableReason: OptionalString,
    clientWriteId: ClientWriteId.optional()
  })
)

export const MatterSetAssigneesParams = lazyZodSchema(() =>
  z.object({
    issueId: requiredString('Issue ID is required'),
    memberIds: z.array(z.string()),
    clientWriteId: ClientWriteId.optional()
  })
)

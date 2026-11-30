import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_HOST_ID_MAX_LENGTH } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

const projectGroupListParams = lazyZodSchema(() => z.strictObject({}).optional())
const projectGroupListResult = lazyZodSchema(() =>
  z.object({
    groups: z.array(
      z.object({
        /** Stable id; project.list rows use it as projectGroupId. */
        id: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
        name: z.string().max(512),
        /** Root rank, null for unranked roots; nested groups use tabOrder. */
        order: z.number().finite().nullable(),
        /** Sibling order and tie-breaker for root ranks. */
        tabOrder: z.number().finite(),
        /** Parent group id for nested groups; null for a root group. */
        parentGroupId: z.string().max(PLUGIN_HOST_ID_MAX_LENGTH).nullable()
      })
    )
  })
)

export const PLUGIN_PROJECT_GROUP_API = {
  'projectGroup.list': spec({
    summary:
      'Lists the project groups on this host. Group ids match `project.list` rows’ `projectGroupId`; nested groups name their `parentGroupId`. For roots, null `order` sorts before every ranked root; ties use `tabOrder`. Nested groups use `tabOrder`. Does not reveal filesystem paths or hook settings.',
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: projectGroupListParams,
    result: projectGroupListResult
  })
}

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_HOST_ID_MAX_LENGTH } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

export const PLUGIN_HOST_LIST_LIMIT = 200
export const PLUGIN_HOST_NAME_MAX = 200

const hostListParams = lazyZodSchema(() => z.strictObject({}).optional())
const hostListResult = lazyZodSchema(() =>
  z.object({
    hosts: z
      .array(
        z.object({
          /** `ssh:<connection>`, the `hostId` that `workspace.list` and `project.list` give. */
          id: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
          /** The name you gave it, or a stand-in when that name contains its address or a username. */
          name: z.string().max(PLUGIN_HOST_NAME_MAX),
          /** Orca is connected to it now. */
          connected: z.boolean()
        })
      )
      .max(PLUGIN_HOST_LIST_LIMIT),
    /** More hosts exist than the list holds. */
    truncated: z.boolean()
  })
)

export const PLUGIN_HOST_LIST_API = {
  'host.list': spec({
    summary:
      'The SSH hosts set up in Orca: id, name and whether Orca is connected. Never gives an address, user, port, key or other connection setting; a host whose name contains its address or a username gets a stand-in name.',
    since: 11,
    scope: 'any-workspace',
    capability: 'host:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: hostListParams,
    result: hostListResult
  })
}

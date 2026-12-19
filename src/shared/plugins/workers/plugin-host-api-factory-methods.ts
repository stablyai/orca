import { z } from 'zod'
import { isFactoryWorkerName } from '../../factory-workers/factory-worker-chat'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

const openWorkerChatParams = lazyZodSchema(() =>
  z.strictObject({
    name: z.string().max(80).refine(isFactoryWorkerName, 'not a factory worker name'),
    herdrSession: z
      .string()
      .regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/)
      .optional()
  })
)
const openWorkerChatResult = lazyZodSchema(() => z.object({ name: z.string() }))

export const PLUGIN_FACTORY_API = {
  'factory.openWorkerChat': spec({
    summary:
      'Opens one local factory worker in a terminal of the focused workspace, with the Chat view available.',
    since: 10,
    scope: 'active-workspace',
    capability: 'factory-workers:chat',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: openWorkerChatParams,
    result: openWorkerChatResult
  })
}

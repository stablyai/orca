import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { LOCAL_TASK_ID_PATTERN } from '../../local-tasks/local-task'
import { OptionalString, requiredString } from '../rpc-param-primitives'

// The id names a file on the host, so only T-<n> is accepted.
const taskId = () => z.string().regex(LOCAL_TASK_ID_PATTERN, 'Task ids look like T-42')

export const LocalTaskGet = lazyZodSchema(() => z.object({ id: taskId() }))

export const LocalTaskCreate = lazyZodSchema(() =>
  z.object({
    title: requiredString('Missing task title'),
    note: OptionalString,
    project: OptionalString,
    createdBy: OptionalString
  })
)

export const LocalTaskClaim = lazyZodSchema(() =>
  z.object({ id: taskId(), as: requiredString('Missing --as <name>') })
)

export const LocalTaskRelease = lazyZodSchema(() =>
  z.object({ id: taskId(), as: OptionalString, force: z.boolean().optional() })
)

export const LocalTaskClose = lazyZodSchema(() =>
  z.object({ id: taskId(), status: z.enum(['done', 'canceled']), reason: OptionalString })
)

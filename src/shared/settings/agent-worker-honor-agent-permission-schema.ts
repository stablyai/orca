import type { TuiAgent } from '../agent-launch/catalog/tui-agent'
import * as z from 'zod'
import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import { normalizeAgentWorkerHonorAgentPermission } from '../agent-launch/permissions/tui-agent-permission-choice'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const WorkerPermissionSchema = lazyZodSchema(() =>
  z.unknown().transform(normalizeAgentWorkerHonorAgentPermission)
)

export const WorkerPermissionUpdateSchema = lazyZodSchema(
  (): z.ZodType<Partial<Record<TuiAgent, boolean>>> =>
    z.record(z.string().refine(isTuiAgent), z.boolean())
)

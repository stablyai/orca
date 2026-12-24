import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginSessionReferenceSchema } from '../workers/plugin-session-reference'

export const pluginHistorySelectionSchema = lazyZodSchema(() =>
  pluginSessionReferenceSchema.required({ workspaceId: true })
)

export const pluginSessionHistoryInvocationSchema = lazyZodSchema(() =>
  z.strictObject({
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    historyToken: z.string().regex(/^[a-f0-9]{64}$/),
    sourcePath: z.string().min(1).max(32768),
    session: pluginHistorySelectionSchema
  })
)

export type PluginSessionHistoryInvocation = z.infer<typeof pluginSessionHistoryInvocationSchema>

export function pluginHistoryMenuAction(
  pluginKey: string,
  commandId: string,
  { historyToken, revision, session }: PluginSessionHistoryInvocation
): string {
  return JSON.stringify([pluginKey, commandId, historyToken, revision, session.workspaceId])
}

import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { z } from 'zod'
export const UnsentThreadParams = lazyZodSchema(() => {
  const id = z.string().min(1).max(512)
  const pair = { sessionId: id, targetId: id, operation: z.string().regex(/^\d{13}-[0-9a-f]{32}$/) }
  return z.discriminatedUnion('action', [
    z.object({ action: z.literal('begin'), sessionId: id, workspaceId: id }).strict(),
    z
      .object({ action: z.literal('answer'), sessionId: id, clientMessageId: id, fingerprint: id })
      .strict(),
    z
      .object({
        action: z.literal('inspect'),
        sessionId: id,
        protectionOnly: z.boolean().optional()
      })
      .strict(),
    z
      .object({
        action: z.literal('prepare'),
        ...pair,
        workspaceId: id,
        path: z.string().min(1).max(32768)
      })
      .strict(),
    z.object({ action: z.enum(['retire', 'release', 'recover']), ...pair }).strict()
  ])
})
export type UnsentThreadRequest = z.infer<typeof UnsentThreadParams>
export type UnsentThreadResult = {
  eligible: boolean
  answer?: 'accepted' | 'changed' | 'rejected' | 'waiting'
  protected?: boolean
  reopened?: boolean
  awaitingView?: boolean
  retired?: boolean
  tabId?: string
  workspaceId?: string
}

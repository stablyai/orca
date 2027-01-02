import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const backendTeamRulesSchema = lazyZodSchema(() => {
  const identity = z.object({ userId: z.string(), cloudProfileId: z.string() })
  return z.object({
    op: z.literal('teamRules'),
    profile: z.object({
      id: z.string().min(1),
      name: z.string(),
      avatar: z.object({
        kind: z.literal('initials'),
        initials: z.string(),
        color: z.literal('neutral')
      }),
      kind: z.enum(['local', 'cloud-linked']),
      createdAt: z.number(),
      updatedAt: z.number(),
      lastOpenedAt: z.number(),
      cloud: identity
        .extend({
          email: z.string(),
          displayName: z.string().optional(),
          activeOrgId: z.string().optional(),
          activeOrgName: z.string().optional(),
          linkedAt: z.number(),
          unexpectedSignoutEventId: z.string().optional(),
          lastAgentCliLock: identity
            .extend({
              profileId: z.string(),
              mode: z.enum(['not_governed', 'member', 'off', 'remind', 'auto', 'unknown'])
            })
            .optional()
        })
        .optional()
    }),
    session: z
      .object({
        identity: identity.optional(),
        capabilities: z.object({
          flags: z.record(z.string(), z.boolean()),
          invalidEnterpriseSso: z.boolean().optional(),
          refreshedAt: z.number(),
          refreshedAtSource: z.enum(['server', 'fallback']).optional(),
          receivedAt: z.number().optional(),
          teamPolicy: z.looseObject({ orgIds: z.array(z.string().min(1)).min(1) }).optional(),
          consoleOrigin: z.string().optional()
        }),
        organizations: z
          .array(z.object({ orgId: z.string(), name: z.string(), role: z.string().optional() }))
          .optional()
      })
      .nullable(),
    unreadable: z.boolean().optional()
  })
})

export type BackendTeamRules = z.infer<typeof backendTeamRulesSchema>

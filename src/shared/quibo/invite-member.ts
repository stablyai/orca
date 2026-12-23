import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** A cloud runner is a machine, so nobody is invited as one. */
export const QUIBO_INVITE_ROLES = ['member', 'viewer', 'admin', 'owner'] as const
export type QuiboInviteRole = (typeof QUIBO_INVITE_ROLES)[number]

export const QUIBO_INVITE_HOURS = 72

export const QuiboInviteMemberResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('ok', [
    /** The engine shows the code only once and keeps its hash. */
    z.object({ ok: z.literal(true), memberId: z.string(), login: z.string(), code: z.string() }),
    z.object({
      ok: z.literal(false),
      error: z.string().optional(),
      /** The member was added, but has no code. */
      memberId: z.string().optional(),
      /** The engine did not answer, so it may have done the step. */
      unconfirmed: z.boolean().optional()
    })
  ])
)
export type QuiboInviteMemberResult = z.infer<typeof QuiboInviteMemberResultSchema>

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const QuiboGetOrgSnapshotParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1)
  })
)

export const QuiboDecideApprovalParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    approvalId: z.string().min(1),
    decision: z.enum(['approved', 'rejected']),
    note: z.string().optional()
  })
)

export const QuiboLaunchTicketParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    ticketId: z.string().min(1)
  })
)

/** For `quibo.getUsage` and `quibo.getEvals`. */
export const QuiboGetUsageParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1),
    /** Compared with when a session ended or a ticket was done; everything when omitted. */
    from: z.iso.datetime().optional()
  })
)

export const QuiboGetRepeatedFailuresParams = lazyZodSchema(() =>
  z.object({
    orgName: z.string().min(1)
  })
)

export type QuiboGetOrgSnapshotArgs = z.infer<typeof QuiboGetOrgSnapshotParams>
export type QuiboDecideApprovalArgs = z.infer<typeof QuiboDecideApprovalParams>
export type QuiboLaunchTicketArgs = z.infer<typeof QuiboLaunchTicketParams>
export type QuiboGetUsageArgs = z.infer<typeof QuiboGetUsageParams>

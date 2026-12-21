import { z } from 'zod'

export const QuiboGetOrgSnapshotParams = z.object({
  orgName: z.string().min(1)
})

export const QuiboDecideApprovalParams = z.object({
  orgName: z.string().min(1),
  approvalId: z.string().min(1),
  decision: z.enum(['approved', 'rejected']),
  note: z.string().optional()
})

export const QuiboLaunchTicketParams = z.object({
  orgName: z.string().min(1),
  ticketId: z.string().min(1)
})

export type QuiboGetOrgSnapshotArgs = z.infer<typeof QuiboGetOrgSnapshotParams>
export type QuiboDecideApprovalArgs = z.infer<typeof QuiboDecideApprovalParams>
export type QuiboLaunchTicketArgs = z.infer<typeof QuiboLaunchTicketParams>

import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { known } from './ticket-facts-schema'

export const EXTERNAL_PHASES = [
  'queued',
  'spec',
  'implementation',
  'verification',
  'review',
  'merge',
  'deploy',
  'done',
  'unknown'
] as const

/** What another tool says of a ticket it keeps too. A value a newer engine adds reads as unknown. */
export const QuiboExternalTicketSchema = lazyZodSchema(() =>
  z.object({
    phase: z.enum(EXTERNAL_PHASES).catch('unknown'),
    status: known(z.string()),
    url: known(z.string()),
    /** Null from an engine that does not say. */
    createdAt: known(z.string()),
    pullRequests: z
      .array(
        z.object({
          repo: z.string(),
          number: z.number().int().positive(),
          url: known(z.string()),
          state: known(z.enum(['open', 'draft', 'merged', 'closed'])),
          ci: known(z.enum(['passing', 'failing', 'pending'])),
          review: known(z.enum(['approved', 'changes', 'pending', 'none']))
        })
      )
      .catch([])
  })
)

/** The fields of a ticket that another tool keeps too. Older engines and hosts do not send them. */
export const externalTicketFields = () => ({
  /** Who works on it instead of Quibo, or `finished`. Nothing here may start or change such a ticket. */
  heldBy: z.string().optional(),
  /** The id of its card in the source it was brought in from, such as a Notion page. */
  externalId: z.string().optional(),
  /** The short name people use for it there. */
  externalKey: z.string().optional(),
  external: QuiboExternalTicketSchema.optional().catch(undefined)
})

export type QuiboExternalTicket = z.infer<typeof QuiboExternalTicketSchema>
export type QuiboExternalPhase = QuiboExternalTicket['phase']
export type QuiboExternalPullRequest = QuiboExternalTicket['pullRequests'][number]

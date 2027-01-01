import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const sessionCount = () => z.number().int().min(0)
/** The question about moving sessions after an account pick. `asked`: the host handed a window
 *  one question, a replaced one again; it cannot know that the window drew it. `list_failed`:
 *  `unread` sessions were left out, 0 when no list could be made. The counts of `finished` other
 *  than `offered` add up to it. */
export const accountSessionMoveSchema = lazyZodSchema(() => {
  const provider = z.enum(['claude', 'codex'])
  return z.discriminatedUnion('stage', [
    z.strictObject({ provider, stage: z.literal('list_failed'), unread: sessionCount() }),
    z.strictObject({ provider, stage: z.enum(['asked', 'accepted']), offered: sessionCount() }),
    z.strictObject({
      provider,
      stage: z.literal('finished'),
      offered: sessionCount(),
      moved: sessionCount(),
      gone: sessionCount(),
      account_busy: sessionCount(),
      changed: sessionCount(),
      busy: sessionCount(),
      read_failed: sessionCount(),
      not_moved: sessionCount(),
      stopped: sessionCount(),
      unconfirmed: sessionCount()
    })
  ])
})
export type AccountSessionMoveProps = z.infer<typeof accountSessionMoveSchema>

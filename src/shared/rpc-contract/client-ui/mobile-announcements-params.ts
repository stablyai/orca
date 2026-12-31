import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** `add` marks announcements as had; without it the call only reads. */
export const MobileAnnouncementsSeenParams = lazyZodSchema(() =>
  z.object({ add: z.array(z.string().min(1).max(64)).max(64).optional() })
)

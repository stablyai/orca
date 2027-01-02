import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Corner card promotions without events of their own; Chat UI, the App rail and the star request have theirs. */
const PROMO_CARDS = [
  'announcement',
  'threads-status-tip',
  'unified-sidebar-intro',
  'bots-teammate',
  'bot-work-intro',
  'language-pack',
  'claude-theme-sync',
  'agent-session-search',
  'orca-cli',
  'cmd-j-palette',
  'voice-dictation'
] as const

// Unsampled because each profile sends at most one `shown` and one answer per card.
export const promoCardActionSchema = lazyZodSchema(() =>
  z
    .object({
      card: z.enum(PROMO_CARDS),
      // `accepted` is the card's main button, e.g. Show me or Try it; `dismissed` is Not now, × or Escape.
      action: z.enum(['shown', 'accepted', 'dismissed'])
    })
    .strict()
)

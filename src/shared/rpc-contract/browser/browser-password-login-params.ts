import { z } from 'zod'
import { BrowserTarget, requiredString } from '../rpc-param-primitives'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Why strict: these name a page and a saved login, never a value; an unknown key (say `password`)
// is refused rather than silently dropped, so no caller can believe it passed one.
export const BrowserPasswordLogins = lazyZodSchema(() =>
  BrowserTarget.extend({
    page: requiredString('Missing required --page')
  }).strict()
)

export const BrowserPasswordLogin = lazyZodSchema(() =>
  BrowserTarget.extend({
    page: requiredString('Missing required --page'),
    entry: z.string().min(1).max(200).optional(),
    username: z.string().min(1).max(1000).optional(),
    submit: z.boolean().optional(),
    /** The bot run's Orca token (ORCA_BOT_TOOLS_TOKEN); main checks it to know which bot is asking. */
    botToken: z.string().min(1).max(512).optional()
  }).strict()
)

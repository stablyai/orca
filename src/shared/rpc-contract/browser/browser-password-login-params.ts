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
    submit: z.boolean().optional()
  }).strict()
)

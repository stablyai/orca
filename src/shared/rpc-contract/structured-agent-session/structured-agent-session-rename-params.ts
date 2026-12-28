import { lazyZodSchema } from '../../schema/lazy-zod-schema'
// Split out of structured-agent-session-params.ts, which is at its line limit.

import { z } from 'zod'
import { OptionsParams } from './structured-agent-session-params'
import { SessionId } from './structured-agent-session-identifiers'

export const AdoptCodexThreadNamesParams = lazyZodSchema(() =>
  z.strictObject({ sessionIds: z.array(SessionId).min(1).max(1000) })
)

// Why `legacyAlias`: a window uploading a tab rename it saved before names lived on the host must
// not overwrite a rename the user has made since. The host trims and bounds `name` itself.
// Why `expectedName`/`expectedNameSource`: a lost-reply retry applies only while the chat still
// holds its prior name (or already bears `name`), never overwriting an intervening rename.
export const RenameParams = lazyZodSchema(() =>
  OptionsParams.extend({
    name: z.string().min(1).max(4096),
    legacyAlias: z.literal(true).optional(),
    expectedName: z.string().min(1).max(4096).nullable().optional(),
    expectedNameSource: z.literal('user').nullable().optional()
  }).strict()
)

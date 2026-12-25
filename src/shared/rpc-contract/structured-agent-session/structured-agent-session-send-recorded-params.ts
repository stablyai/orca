import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
// Split out of structured-agent-session-params.ts, which is at its line limit.

import { OptionsParams } from './structured-agent-session-params'
import { Identifier } from './structured-agent-session-identifiers'

export const SendRecordedParams = lazyZodSchema(() =>
  OptionsParams.extend({
    clientMessageId: Identifier('Invalid client message id')
  }).strict()
)

export type SendRecordedResult = {
  recorded: boolean
  /** Proven never taken. Absent when the host cannot read its record, and on older hosts. */
  neverAdmitted?: true
}

export const MAX_EARLIER_OPERATIONS_QUERY = 128

export type EarlierOperationsResult = {
  earliestSequence: number | null
  supportsFromSequence?: true
}

export const EarlierOperationsParams = lazyZodSchema(() =>
  OptionsParams.extend({
    operationIds: z
      .array(Identifier('Invalid operation id'))
      .min(1)
      .max(MAX_EARLIER_OPERATIONS_QUERY),
    beforeSequence: z.number().int().nonnegative(),
    epoch: Identifier('Invalid journal epoch').optional()
  }).strict()
)

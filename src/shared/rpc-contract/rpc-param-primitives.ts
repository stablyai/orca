import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { isAbsoluteBrowserUrl } from '../browser/client-hosting/browser-expected-url'
import { memoizeStringResult } from '../collections/string-result-cache'

// ~300 declarations repeat ~170 messages; zod schemas are immutable, so equal messages can share one instance.
const MAX_CACHED_VALIDATION_MESSAGES = 256

// Lenient readers coerce bad values instead of rejecting them, so JSON Schema cannot see their wire type.
// Declare it in .meta(): rpc-params-contract.snapshot.json and its compat check read only that declaration.

// Preserve legacy nonnumeric/nonfinite limits as absent. Zod v4 needs outer optional(): one hidden by pipe
// still makes object keys required.
export const OptionalFiniteNumber = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined))
    .pipe(z.union([z.number(), z.undefined()]))
    .optional()
    .meta({ type: 'number' })
)

export const OptionalPositiveInt = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
    )
    .pipe(z.union([z.number(), z.undefined()]))
    .optional()
    .meta({ type: 'number' })
)

export const OptionalString = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) => (typeof value === 'string' && value.length > 0 ? value : undefined))
    .pipe(z.union([z.string(), z.undefined()]))
    .optional()
    .meta({ type: 'string' })
)

export const OptionalPlainString = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) => (typeof value === 'string' ? value : undefined))
    .pipe(z.union([z.string(), z.undefined()]))
    .optional()
    .meta({ type: 'string' })
)

export const OptionalBoolean = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) => (typeof value === 'boolean' ? value : undefined))
    .pipe(z.union([z.boolean(), z.undefined()]))
    .optional()
    .meta({ type: 'boolean' })
)

// Preserve three update meanings: undefined leaves unchanged, null clears, number sets.
export const TriStateLinkedIssue = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) => {
      if (value === null) {
        return null
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value
      }
      return undefined
    })
    .pipe(z.union([z.number(), z.null(), z.undefined()]))
    .optional()
    .meta({ type: ['number', 'null'] })
)

// Legacy browser targeting permits empty worktree (“any worktree”) but requires a nonempty page; preserve that asymmetry.
export const BrowserTarget = lazyZodSchema(() =>
  z.object({
    worktree: OptionalPlainString,
    page: OptionalString
  })
)

/** The target of a command that acts on the page, which may name the URL it was meant for. */
export const ExpectUrlBrowserTarget = lazyZodSchema(() =>
  BrowserTarget.extend({
    expectUrl: z
      .custom<string>((v) => typeof v === 'string' && isAbsoluteBrowserUrl(v), {
        message: '--expect-url must be an absolute URL, like https://example.com/chat/a'
      })
      .optional()
      .meta({ type: 'string' })
  })
)

export const requiredString = memoizeStringResult(
  (message: string) =>
    z
      .unknown()
      .transform((value) => (typeof value === 'string' ? value : ''))
      .pipe(z.string().min(1, message))
      .meta({ type: 'string', minLength: 1 }),
  MAX_CACHED_VALIDATION_MESSAGES
)

export const requiredStringAllowingEmpty = memoizeStringResult(
  (message: string) =>
    z
      .unknown()
      .refine((value): value is string => typeof value === 'string', { message })
      .meta({ type: 'string' }),
  MAX_CACHED_VALIDATION_MESSAGES
)

export const requiredNumber = memoizeStringResult(
  (message: string) =>
    z
      .unknown()
      .transform((value) =>
        typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN
      )
      .pipe(z.number().refine((v) => Number.isFinite(v), { message }))
      .meta({ type: 'number' }),
  MAX_CACHED_VALIDATION_MESSAGES
)

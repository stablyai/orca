import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  BrowserTarget,
  OptionalBoolean,
  OptionalPositiveInt,
  OptionalString
} from '../rpc-param-primitives'

export const Snapshot = lazyZodSchema(() => {
  const optionalBoolean = unwrapLazyZodSchema(OptionalBoolean)
  return unwrapLazyZodSchema(BrowserTarget).extend({
    interactive: optionalBoolean,
    compact: optionalBoolean,
    depth: unwrapLazyZodSchema(OptionalPositiveInt),
    selector: unwrapLazyZodSchema(OptionalString),
    urls: optionalBoolean,
    delta: optionalBoolean,
    full: optionalBoolean
  })
})

type BrowserTargetFields = keyof z.infer<typeof BrowserTarget>

export type BrowserSnapshotOptions = Omit<z.infer<typeof Snapshot>, BrowserTargetFields>

export const Screenshot = lazyZodSchema(() => {
  const optionalBoolean = unwrapLazyZodSchema(OptionalBoolean)
  return unwrapLazyZodSchema(BrowserTarget).extend({
    format: z
      .unknown()
      .transform((v) => (v === 'png' || v === 'jpeg' ? v : undefined))
      .pipe(z.union([z.enum(['png', 'jpeg']), z.undefined()]))
      .optional(),
    ifChanged: optionalBoolean,
    annotate: optionalBoolean
  })
})

export type BrowserScreenshotOptions = Omit<z.infer<typeof Screenshot>, BrowserTargetFields>

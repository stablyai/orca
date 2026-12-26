import * as z from 'zod'
import { boundedSheetRange } from '../google/sheets-bounded-range'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { GoogleCallParams as Call, GoogleRef as Ref } from './google-call-params'

const Tab = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(200)
    .refine((value) => value.trim().length > 0, 'Give a nonblank tab name.')
)
const Range = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .max(100)
    .refine((value) => boundedSheetRange(value) !== null, {
      message: 'Give a bounded range such as A1:F50, and the tab with --tab.'
    })
)
const Target = { ...Call, ref: Ref, tab: Tab.optional() }

export const SheetsClearParams = lazyZodSchema(() => z.object({ ...Target, range: Range }))

export const SheetsTabCreateParams = lazyZodSchema(() =>
  z.object({ ...Call, ref: Ref, title: Tab })
)

export const SheetsTabRenameParams = lazyZodSchema(() => z.object({ ...Target, title: Tab }))

export const SheetsTabDuplicateParams = lazyZodSchema(() => z.object({ ...Target, title: Tab }))

export const SheetsTabDeleteParams = lazyZodSchema(() => z.object({ ...Call, ref: Ref, tab: Tab }))

const Dimensions = {
  ...Target,
  axis: lazyZodSchema(() => z.enum(['rows', 'columns'])),
  start: lazyZodSchema(() => z.number().int().positive()),
  count: lazyZodSchema(() => z.number().int().positive())
}

export const SheetsInsertParams = lazyZodSchema(() => z.object(Dimensions))

export const SheetsDeleteParams = lazyZodSchema(() => z.object(Dimensions))

export const SheetsSortParams = lazyZodSchema(() =>
  z.object({
    ...Target,
    range: Range,
    column: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{1,3}$/, 'Give a column letter such as B or AA.'),
    order: z.enum(['asc', 'desc']).optional()
  })
)

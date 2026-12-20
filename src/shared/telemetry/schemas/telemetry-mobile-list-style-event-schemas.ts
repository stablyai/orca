import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// A paired phone's Sessions and Workspaces rows: Classic is the dense rows, Simple the one-line rows.
export const mobileListStyleSchema = lazyZodSchema(() => z.enum(['classic', 'simple']))
// new_default: a fresh install that started on Simple; opted_in: chose Simple; classic: on Classic.
export const mobileListStyleCohortSchema = lazyZodSchema(() =>
  z.enum(['new_default', 'opted_in', 'classic'])
)

export const mobileListStyleIntroActionSchema = lazyZodSchema(() =>
  z.object({ action: z.enum(['shown', 'tried', 'dismissed']) }).strict()
)

export const mobileListStyleChangedSchema = lazyZodSchema(() =>
  z
    .object({
      style: mobileListStyleSchema,
      source: z.enum(['intro_note', 'options'])
    })
    .strict()
)

// Once per phone and UTC day, when it shows either list. Not `cohort`: that key marks onboarding events.
export const mobileListUsedSchema = lazyZodSchema(() =>
  z.object({ style: mobileListStyleSchema, list_cohort: mobileListStyleCohortSchema }).strict()
)

export const mobileListStyleEventSchemas = {
  mobile_list_style_intro_action: mobileListStyleIntroActionSchema,
  mobile_list_style_changed: mobileListStyleChangedSchema,
  mobile_list_used: mobileListUsedSchema
}

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_DECLARATIVE_LIMITS as LIMITS } from './plugin-declarative-limits'
import {
  callback,
  component,
  editAck,
  flag,
  label,
  requiredLabel
} from './plugin-declarative-prop-schemas'

/** Catalog 5 (Orca 1.4.323): a single choice that filters as the person types. */
const comboboxProps = lazyZodSchema(() =>
  z
    .object({
      label: requiredLabel,
      labelHidden: flag,
      value: label.optional(),
      defaultValue: label.optional(),
      placeholder: label.optional(),
      /** The search field's placeholder; unset, it uses Orca's translated "Search…". */
      searchPlaceholder: label.optional(),
      /** Shown when no option matches; unset, it uses Orca's translated "No matches". */
      emptyText: label.optional(),
      options: z
        .array(
          z
            .object({
              value: requiredLabel,
              label: requiredLabel,
              description: label.optional(),
              disabled: flag
            })
            .strict()
        )
        .max(LIMITS.maxSelectOptions)
        // Why: cmdk trims option values, so two entries differing only in surrounding spaces
        // would share one highlight identity and the keyboard could not reach the second.
        .refine(
          (entries) =>
            entries.every((entry) => entry.value.trim() !== '') &&
            new Set(entries.map((entry) => entry.value.trim())).size === entries.length,
          {
            message: 'option values must be non-blank and unique, ignoring surrounding spaces'
          }
        ),
      disabled: flag,
      invalid: flag,
      onChange: callback,
      ...editAck
    })
    .strict()
)

export const PLUGIN_DECLARATIVE_COMBOBOX_CATALOG = {
  Combobox: component(comboboxProps, 'none')
} as const

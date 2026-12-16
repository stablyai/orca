import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import {
  PLUGIN_SETTING_LIMIT,
  PLUGIN_SETTING_ENUM_LIMIT
} from '../contributions/plugin-settings-contribution'

export const PLUGIN_SETTING_SCOPE_ID = /^[a-zA-Z0-9_.-]{1,128}$/

export const pluginSettingOptionsSchema = lazyZodSchema(() => {
  const label = safePluginDisplayText(z.string().trim().min(1).max(120))
  return z.strictObject({
    choices: z
      .array(z.strictObject({ value: z.string().min(1).max(256), label }))
      .min(1)
      .max(PLUGIN_SETTING_ENUM_LIMIT),
    scopes: z
      .array(z.strictObject({ id: z.string().regex(PLUGIN_SETTING_SCOPE_ID), label }))
      .max(PLUGIN_SETTING_LIMIT)
      .optional()
  })
})

export type PluginSettingOptions = z.infer<typeof pluginSettingOptionsSchema>

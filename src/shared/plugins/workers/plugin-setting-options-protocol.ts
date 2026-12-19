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

export const settingActionSchema = lazyZodSchema(() =>
  z.strictObject({
    id: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/),
    title: safePluginDisplayText(z.string().trim().min(1).max(80))
  })
)

export const settingRequestSchema = lazyZodSchema(() => {
  const context = z.strictObject({
    bots: z.array(z.strictObject({ id: z.string(), name: z.string() }))
  })
  return z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('form'), context }),
    z.strictObject({ kind: z.literal('options'), key: z.string(), context }),
    z.strictObject({ kind: z.literal('action'), id: z.string() })
  ])
})
export type SettingRequest = z.infer<typeof settingRequestSchema>
export type PluginSettingContext = Extract<SettingRequest, { kind: 'form' }>['context']
export type PluginSettingAction = z.infer<typeof settingActionSchema>

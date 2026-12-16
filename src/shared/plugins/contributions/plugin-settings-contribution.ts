import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginFieldDoc, PLUGIN_PANEL_BRIDGE_SINCE } from '../manifest/plugin-schema-field-docs'

export const PLUGIN_SETTING_LIMIT = 64
export const PLUGIN_SETTING_ENUM_LIMIT = 64
export const PLUGIN_SETTING_STRING_MAX_LENGTH = 10_000

const SINCE = PLUGIN_PANEL_BRIDGE_SINCE
const scalar = lazyZodSchema(() =>
  z.union([z.string().max(PLUGIN_SETTING_STRING_MAX_LENGTH), z.number().finite(), z.boolean()])
)

const dependencyKey = lazyZodSchema(() => z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/))
const condition = lazyZodSchema(() =>
  z.strictObject({
    key: dependencyKey.meta(formDoc('Name of a non-secret parent field.')),
    equals: scalar.meta(formDoc('Expected scalar value.'))
  })
)
const heading = lazyZodSchema(() => safePluginDisplayText(z.string().trim().min(1).max(80)))
const formDoc = (description: string) => pluginFieldDoc(description, '1.4.311')

/**
 * One setting Orca shows under the plugin in Settings, described with a subset of JSON Schema.
 * Code reads it with `settings.get(key)` (the `settings:own` capability) and hears changes with
 * `settings.onDidChange`; an unset setting reads as its `default`.
 */
export const pluginSettingContributionSchema = lazyZodSchema(() =>
  z
    .strictObject({
      key: z
        .string()
        .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, 'starts with a letter; letters, digits, . _ -')
        .meta(
          pluginFieldDoc('Key code reads and writes, unique in this plugin.', SINCE, ['apiUrl'])
        ),
      title: safePluginDisplayText(z.string().min(1).max(120)).meta(
        pluginFieldDoc('Label shown in Settings.', SINCE, ['Server URL'])
      ),
      description: safePluginDisplayText(z.string().max(1000))
        .optional()
        .meta(pluginFieldDoc('Help text shown under the label.', SINCE)),
      type: z
        .enum(['string', 'number', 'integer', 'boolean'])
        .meta(pluginFieldDoc('JSON Schema type of the value.', SINCE, ['string'])),
      default: scalar
        .optional()
        .meta(pluginFieldDoc('Value read while the person has not set one.', SINCE)),
      section: heading.optional().meta(formDoc('Section heading.')),
      group: heading.optional().meta(formDoc('Group within the section.')),
      order: z
        .number()
        .int()
        .min(-10000)
        .max(10000)
        .optional()
        .meta(formDoc('Position in the form, lowest first.')),
      visibleWhen: condition.optional().meta(formDoc('Show only when another setting matches.')),
      enabledWhen: condition
        .optional()
        .meta(formDoc('Allow editing only when another setting matches.')),
      dependsOn: z
        .array(dependencyKey)
        .min(1)
        .max(16)
        .optional()
        .meta(formDoc('Parent keys required before requesting choices.')),
      secret: z
        .boolean()
        .optional()
        .meta(formDoc('Write-only input backed by secrets:own, never ordinary settings.')),
      dynamicOptions: z
        .boolean()
        .optional()
        .meta(
          pluginFieldDoc(
            'Ask the approved worker for choices and optional scope overrides when Settings opens.',
            '1.4.311'
          )
        ),
      enum: z
        .array(z.union([z.string().max(256), z.number().finite()]))
        .min(1)
        .max(PLUGIN_SETTING_ENUM_LIMIT)
        .optional()
        .meta(pluginFieldDoc('Allowed values; Settings shows a picker.', SINCE)),
      enumLabels: z
        .array(safePluginDisplayText(z.string().min(1).max(120)))
        .max(PLUGIN_SETTING_ENUM_LIMIT)
        .optional()
        .meta(pluginFieldDoc('Picker labels, one per `enum` value.', SINCE)),
      minimum: z
        .number()
        .finite()
        .optional()
        .meta(pluginFieldDoc('Numbers: smallest value.', SINCE)),
      maximum: z
        .number()
        .finite()
        .optional()
        .meta(pluginFieldDoc('Numbers: largest value.', SINCE)),
      maxLength: z
        .number()
        .int()
        .min(1)
        .max(PLUGIN_SETTING_STRING_MAX_LENGTH)
        .optional()
        .meta(pluginFieldDoc('Strings: most characters.', SINCE)),
      multiline: z
        .boolean()
        .optional()
        .meta(pluginFieldDoc('Strings: a multi-line text box.', SINCE)),
      placeholder: safePluginDisplayText(z.string().max(120))
        .optional()
        .meta(pluginFieldDoc('Strings and numbers: hint shown while empty.', SINCE))
    })
    .superRefine((setting, ctx) => {
      if (setting.key === 'constructor' || setting.key === 'prototype') {
        ctx.addIssue({ code: 'custom', path: ['key'], message: 'reserved storage key' })
      }
      if (
        setting.secret &&
        (setting.type !== 'string' ||
          setting.default !== undefined ||
          setting.multiline ||
          setting.enum ||
          setting.dynamicOptions ||
          setting.placeholder)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['secret'],
          message: 'requires a single-line string without default, placeholder or choices'
        })
      }
      if (setting.dependsOn && !setting.dynamicOptions) {
        ctx.addIssue({ code: 'custom', path: ['dependsOn'], message: 'requires dynamicOptions' })
      }
      if (
        setting.dynamicOptions &&
        (setting.type !== 'string' || setting.enum || setting.multiline)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['dynamicOptions'],
          message: 'requires a single-line string without enum'
        })
      }
      if (setting.enumLabels && setting.enumLabels.length !== setting.enum?.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['enumLabels'],
          message: 'needs one label per enum value'
        })
      }
      for (const [index, value] of (setting.enum ?? []).entries()) {
        if (pluginSettingValueIssue(setting, value, false)) {
          ctx.addIssue({
            code: 'custom',
            path: ['enum', index],
            message: `is not a ${setting.type}`
          })
        }
      }
      const issue =
        setting.default === undefined ? null : pluginSettingValueIssue(setting, setting.default)
      if (issue) {
        ctx.addIssue({ code: 'custom', path: ['default'], message: issue })
      }
    })
    .meta({
      id: 'SettingContribution',
      description:
        'A setting shown under the plugin in Settings. Requires the `settings:own` capability, which is also how code reads it.'
    })
)

export type PluginSettingContribution = z.infer<typeof pluginSettingContributionSchema>

/** Why `value` cannot be this setting's value, or null when it can. */
export function pluginSettingValueIssue(
  setting: Pick<
    PluginSettingContribution,
    'type' | 'enum' | 'minimum' | 'maximum' | 'maxLength' | 'secret'
  >,
  value: unknown,
  checkEnum = true
): string | null {
  if (setting.secret) {
    return 'belongs in the secret store'
  }
  const isNumber = typeof value === 'number' && Number.isFinite(value)
  const typeOk =
    setting.type === 'string'
      ? typeof value === 'string'
      : setting.type === 'boolean'
        ? typeof value === 'boolean'
        : isNumber && (setting.type === 'number' || Number.isInteger(value))
  if (!typeOk) {
    return `must be ${setting.type === 'integer' ? 'an integer' : `a ${setting.type}`}`
  }
  if (checkEnum && setting.enum && !setting.enum.some((allowed) => allowed === value)) {
    return `must be one of ${setting.enum.map((allowed) => JSON.stringify(allowed)).join(', ')}`
  }
  if (isNumber && setting.minimum !== undefined && value < setting.minimum) {
    return `must be at least ${setting.minimum}`
  }
  if (isNumber && setting.maximum !== undefined && value > setting.maximum) {
    return `must be at most ${setting.maximum}`
  }
  const maxLength = setting.maxLength ?? PLUGIN_SETTING_STRING_MAX_LENGTH
  if (typeof value === 'string' && value.length > maxLength) {
    return `must be at most ${maxLength} characters`
  }
  return null
}

/** A dependency can only refer to a non-secret field in the same form. */
export function validSettingDependencies(fields: readonly PluginSettingContribution[]): boolean {
  const known = new Map(fields.map((field) => [field.key, field]))
  if (known.size !== fields.length) {
    return false
  }
  const visiting = new Set<string>()
  const done = new Set<string>()
  function visit(field: PluginSettingContribution): boolean {
    if (done.has(field.key)) {
      return true
    }
    if (visiting.has(field.key)) {
      return false
    }
    visiting.add(field.key)
    const parents = [...(field.dependsOn ?? [])]
    for (const test of [field.visibleWhen, field.enabledWhen]) {
      if (!test) {
        continue
      }
      const parent = known.get(test.key)
      if (!parent || pluginSettingValueIssue(parent, test.equals)) {
        return false
      }
      parents.push(test.key)
    }
    for (const key of parents) {
      const parent = known.get(key)
      if (!parent || parent.secret || !visit(parent)) {
        return false
      }
    }
    visiting.delete(field.key)
    done.add(field.key)
    return true
  }
  return fields.every(visit)
}

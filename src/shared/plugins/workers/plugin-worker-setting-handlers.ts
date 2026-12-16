import type { PluginSettingContribution } from '../contributions/plugin-settings-contribution'
import {
  settingActionSchema,
  settingRequestSchema,
  type PluginSettingContext,
  type PluginSettingAction,
  type PluginSettingOptions
} from './plugin-setting-options-protocol'
export type {
  PluginSettingOptions,
  PluginSettingContext,
  PluginSettingAction,
  PluginSettingContribution
}
export type SettingFieldsHandler = (
  signal: AbortSignal,
  context: PluginSettingContext
) => Promise<PluginSettingContribution[]>
export type SettingActionHandler = (signal: AbortSignal) => Promise<boolean>
export type SettingOptionsHandler = (
  signal: AbortSignal,
  context: PluginSettingContext
) => Promise<PluginSettingOptions>

export type SettingTables = {
  settingFields?: SettingFieldsHandler
  settingActions: Map<string, { action: PluginSettingAction; handler: SettingActionHandler }>
  settingOptions: Map<string, SettingOptionsHandler>
}

export function settingRegistrations(tables: SettingTables) {
  return {
    provideFields(handler: SettingFieldsHandler) {
      if (typeof handler !== 'function' || tables.settingFields) {
        throw new TypeError('Register one fields handler')
      }
      const registered: SettingFieldsHandler = (signal, context) => handler(signal, context)
      tables.settingFields = registered
      return {
        dispose() {
          if (tables.settingFields === registered) {
            delete tables.settingFields
          }
        }
      }
    },
    registerAction(input: PluginSettingAction, handler: SettingActionHandler) {
      const action = settingActionSchema.parse(input)
      if (
        typeof handler !== 'function' ||
        tables.settingActions.has(action.id) ||
        tables.settingActions.size >= 8
      ) {
        throw new TypeError('Register up to eight unique actions')
      }
      const entry = { action, handler }
      tables.settingActions.set(action.id, entry)
      return {
        dispose() {
          if (tables.settingActions.get(action.id) === entry) {
            tables.settingActions.delete(action.id)
          }
        }
      }
    },
    provideOptions(key: string, handler: SettingOptionsHandler) {
      if (typeof handler !== 'function' || tables.settingOptions.has(key)) {
        throw new TypeError('Register one options handler per setting')
      }
      const registered: SettingOptionsHandler = (signal, context) => handler(signal, context)
      tables.settingOptions.set(key, registered)
      return {
        dispose() {
          if (tables.settingOptions.get(key) === registered) {
            tables.settingOptions.delete(key)
          }
        }
      }
    }
  }
}

export async function requestWorkerSettings(
  tables: SettingTables,
  params: unknown,
  signal: AbortSignal
) {
  const input = settingRequestSchema.parse(params)
  if (input.kind === 'action') {
    const handler = tables.settingActions.get(input.id)?.handler
    return handler ? (await handler(signal)) === true : false
  }
  if (input.kind === 'form') {
    return {
      fields: tables.settingFields ? await tables.settingFields(signal, input.context) : [],
      actions: Array.from(tables.settingActions.values(), (entry) => entry.action)
    }
  }
  return (await tables.settingOptions.get(input.key)?.(signal, input.context)) ?? null
}

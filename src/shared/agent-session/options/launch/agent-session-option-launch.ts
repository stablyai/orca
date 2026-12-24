import { allowedAgentPermission } from '../../../agent-launch/permissions/agent-full-access-policy'
import {
  agentChoiceSettingsOccurrences,
  rewriteAgentChoiceSettings,
  readAgentChoiceSettings
} from '../../../agent-launch/choices/agent-choice-settings'
import {
  hasAgentModelOptionValues,
  yieldAgentChoicesToArgs
} from '../../../agent-launch/choices/agent-choice-layers'
import type { AgentType } from '../../../agent-status/contracts/agent-status-types'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '../agent-session-option-catalog'
import type {
  AgentSessionOptionCatalog,
  CatalogModel,
  CatalogOption
} from '../catalog-providers/agent-session-option-catalog-types'
import type { SessionOptionValue } from '../../../native-chat/input/native-chat-session-options'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../agent-launch/permissions/agent-chat-permission-mode-option-id'
import { agentPermissionArgsForLaunch } from '../../../agent-launch/permissions/agent-permission-args'
import {
  readLaunchPermissionChoice,
  agentPermissionHasTerminalChoice
} from '../../../agent-launch/permissions/tui-agent-permission-choice'
import { isTuiAgent } from '../../../agent-launch/catalog/tui-agent-config'
import {
  quoteStartupArg,
  tokenizeStartupCommand
} from '../../../agent-launch/startup/tui-agent-startup-shell'
import { decodeCatalogOptionValue } from '../selection/structured-agent-session-option-codec'

export type ResolvedSessionOptionLaunch = {
  args: string[]
  permissionArgs?: readonly string[]
  appliedValues: Record<string, SessionOptionValue>
}

export function removeOverriddenAgentSessionArgs(
  agent: AgentType,
  values: Record<string, SessionOptionValue> | null | undefined,
  tokens: readonly string[]
): readonly string[] {
  if (!hasAgentModelOptionValues(values)) {
    return tokens
  }
  let result = [...tokens]
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  if (!catalog || !values) {
    return result
  }
  const modelId = typeof values.model === 'string' ? values.model : null
  if (modelId) {
    result = catalog.modelApply.removeAgentArgs?.(result) ?? result
  }
  for (const option of launchOptionsFor(catalog, modelId, values).options) {
    const value = values[option.id]
    if (value !== undefined && option.apply.removeAgentArgs) {
      const settings = option.apply.cli?.find((form) => form.kind === 'settings')
      const decoded = decodeCatalogOptionValue(option.kind, value)
      result = settings
        ? decoded === undefined
          ? result
          : rewriteAgentChoiceSettings(agent, settings.names, result, settings.key, decoded)
        : option.apply.removeAgentArgs(result)
    }
  }
  return result
}

/** Without a model, the catalog's model-independent options still apply; nothing composes. */
function launchOptionsFor(
  catalog: AgentSessionOptionCatalog,
  modelId: string | null,
  values: Readonly<Record<string, unknown>>
): { model: CatalogModel | null; options: CatalogOption[] } {
  const model = (modelId ? findCatalogModel(catalog, modelId) : null) ?? null
  const options = model?.options ?? catalog.unknownModelOptions ?? []
  return {
    model,
    options: [
      ...options,
      ...(catalog.unknownModelOptions ?? []).filter(
        (option) =>
          !options.some((existing) => existing.id === option.id) &&
          ((option.kind.type === 'select' && option.kind.choices.length === 0) ||
            (values[option.id] !== undefined &&
              !option.apply.composedIntoModel &&
              !!option.apply.cli?.length &&
              !!option.apply.launchArgs))
      ),
      ...(catalog.launchOnlyOptions ?? []).filter((option) => values[option.id] !== undefined)
    ]
  }
}

/** Independent CLI options cannot ride the legacy model/effort/mode preferences. */
export function hasIndependentAgentLaunchOptions(
  agent: AgentType,
  values: Readonly<Record<string, unknown>>
): boolean {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  return (
    !!catalog &&
    launchOptionsFor(
      catalog,
      typeof values.model === 'string' ? values.model : null,
      values
    ).options.some((option) => {
      const value = values[option.id]
      return (
        option.id !== 'effort' &&
        !option.apply.composedIntoModel &&
        !!option.apply.launchArgs &&
        decodeCatalogOptionValue(
          option.kind,
          typeof value === 'string' || typeof value === 'boolean' ? value : undefined
        ) !== undefined
      )
    })
  )
}

export function resolveAgentSessionOptionLaunch(
  agent: AgentType,
  values: Record<string, SessionOptionValue> | null | undefined,
  trailingAgentArgs: readonly string[] = [],
  includeCatalogDefaults = true,
  permissionTrailingArgs = trailingAgentArgs,
  modelContext?: string,
  effortContext?: string
): ResolvedSessionOptionLaunch {
  const resolved = resolveModelOptionLaunch(
    agent,
    values,
    trailingAgentArgs,
    includeCatalogDefaults,
    permissionTrailingArgs,
    modelContext,
    effortContext
  )
  const permission = allowedAgentPermission(readLaunchPermissionChoice(values))
  if (!permission || !isTuiAgent(agent) || !agentPermissionHasTerminalChoice(agent, permission)) {
    return resolved
  }
  const userArgs = permissionTrailingArgs.map((token) => quoteStartupArg(token, 'posix')).join(' ')
  const text = agentPermissionArgsForLaunch(agent, permission, userArgs)
  if (text === null) {
    return resolved
  }
  const parsed = tokenizeStartupCommand(text, 'posix')
  const permissionArgs = parsed.ok ? parsed.tokens : []
  return {
    args: [...resolved.args, ...permissionArgs],
    permissionArgs,
    appliedValues: { ...resolved.appliedValues, [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permission }
  }
}

function resolveModelOptionLaunch(
  agent: AgentType,
  values: Record<string, SessionOptionValue> | null | undefined,
  trailingAgentArgs: readonly string[],
  includeCatalogDefaults: boolean,
  originalArgs: readonly string[],
  modelContext?: string,
  effortContext?: string
): ResolvedSessionOptionLaunch {
  if (!hasAgentModelOptionValues(values)) {
    return { args: [], appliedValues: {} }
  }
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  const requestedModelId = typeof values?.model === 'string' ? values.model : null
  const modelId = requestedModelId ?? modelContext ?? null
  if (!catalog || !values) {
    return { args: [], appliedValues: {} }
  }

  const { model, options: modelOptions } = launchOptionsFor(catalog, modelId, values)
  const appliedValues: Record<string, SessionOptionValue> = {}
  let args: string[] = []
  const modelValues = yieldAgentChoicesToArgs(
    agent,
    {
      ...launchModelValues(catalog, model, modelOptions, values, includeCatalogDefaults),
      ...(requestedModelId ? { model: requestedModelId } : {})
    },
    trailingAgentArgs
  )
  const modelOverridden = requestedModelId !== null && modelValues.model === undefined
  const composedRequest = modelOptions.some(
    (option) => option.apply.composedIntoModel && modelValues[option.id] !== undefined
  )
  const appliesModel = Boolean(
    modelId &&
    (requestedModelId || composedRequest) &&
    catalog.modelApply.launchArgs &&
    !modelOverridden
  )

  // A raw --effort still composes the resolved leveled Antigravity id, saved or requested (#39556).
  const compositionValues =
    effortContext !== undefined && modelValues.effort === undefined
      ? { ...modelValues, effort: effortContext }
      : modelValues
  // Why: a repeated model flag can prevent the CLI from starting.
  if (modelId && appliesModel && catalog.modelApply.launchArgs) {
    const composedModelId = catalog.composeModelValue
      ? catalog.composeModelValue(modelId, compositionValues)
      : modelId
    args.push(...catalog.modelApply.launchArgs(composedModelId))
    appliedValues.model = modelId
  }
  for (const option of modelOptions) {
    const value = modelValues[option.id]
    if (
      value === undefined ||
      (agent === 'claude' && option.id === 'effort' && value === 'ultracode')
    ) {
      continue
    }
    if (option.apply.composedIntoModel) {
      if (appliesModel) {
        appliedValues[option.id] = value
      }
      continue
    }
    // Why: options belong to the picked model and may be invalid for the user's model.
    if (!option.apply.launchArgs || modelOverridden) {
      continue
    }
    const settings = option.apply.cli?.find((form) => form.kind === 'settings')
    const effective =
      settings && agentChoiceSettingsOccurrences(agent, settings.names, originalArgs).at(-1)
    if (effective && !readAgentChoiceSettings(effective.value)) {
      continue
    }
    // The CLI reads one settings flag, so a second settings option joins the first one's JSON.
    args =
      settings && agentChoiceSettingsOccurrences(agent, settings.names, args).length > 0
        ? rewriteAgentChoiceSettings(agent, settings.names, args, settings.key, value)
        : [...args, ...option.apply.launchArgs(value, originalArgs)]
    appliedValues[option.id] = value
  }
  return { args, appliedValues }
}

/** Unlisted models also accept the catalog's launch-only efforts, which their picker menu never offers. */
export function launchAcceptsChoice(
  catalog: AgentSessionOptionCatalog,
  model: CatalogModel | null | undefined,
  option: CatalogOption,
  value: SessionOptionValue
): boolean {
  return (
    option.kind.type === 'select' &&
    (option.kind.choices.some((choice) => choice.value === value) ||
      (!model &&
        option.id === 'effort' &&
        typeof value === 'string' &&
        catalog.unknownModelLaunchOnlyEfforts?.includes(value) === true))
  )
}

function launchModelValues(
  catalog: AgentSessionOptionCatalog,
  model: CatalogModel | null,
  options: readonly CatalogOption[],
  values: Readonly<Record<string, unknown>>,
  includeCatalogDefaults: boolean
): Record<string, SessionOptionValue> {
  return Object.fromEntries(
    options.flatMap((option) => {
      const raw = values[option.id]
      const explicitValue = decodeCatalogOptionValue(
        option.kind,
        typeof raw === 'string' || typeof raw === 'boolean' ? raw : undefined
      )
      if (explicitValue !== undefined) {
        if (
          !model &&
          option.kind.type === 'select' &&
          option.kind.choices.length > 0 &&
          !launchAcceptsChoice(catalog, model, option, explicitValue)
        ) {
          return []
        }
        return [[option.id, explicitValue]]
      }
      const launchDefault =
        !option.apply.cli?.some((form) => form.kind === 'settings') &&
        !(option.kind.type === 'select' && option.kind.choices.length === 0)
      return model && includeCatalogDefaults && launchDefault
        ? [[option.id, option.kind.defaultValue]]
        : []
    })
  )
}

/** The model id a launch passes, with the options its argv composes into it (Cursor) folded in. */
export function composeAgentLaunchModel(
  agent: AgentType,
  values: Readonly<Record<string, unknown>>
): string | undefined {
  const modelId = typeof values.model === 'string' ? values.model.trim() : ''
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  if (!modelId || !catalog?.composeModelValue) {
    return modelId || undefined
  }
  const { model, options } = launchOptionsFor(catalog, modelId, values)
  return catalog.composeModelValue(
    modelId,
    launchModelValues(catalog, model, options, values, false)
  )
}

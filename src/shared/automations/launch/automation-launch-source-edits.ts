import type { AgentChoicePatch } from '../../agent-launch/choices/agent-launch-choices'
import type {
  AutomationArgumentEdit,
  AutomationLaunchSetup,
  AutomationLaunchPreferences,
  AutomationLaunchSetupPatch,
  AutomationLaunchSourceEdits
} from './automation-launch-types'
import {
  automationArgumentChoices,
  patchAutomationArguments,
  patchAutomationChoices
} from './automation-launch-choices'
import { patchAutomationLegacyArguments } from './automation-legacy-arguments'
import {
  hasExtraAgentArgs,
  parseExtraAgentArgs
} from '../../agent-launch/startup/automation-extra-agent-args'
import type { TuiAgent } from '../../agent-launch/catalog/tui-agent'
import { isAgentPermissionChoice } from '../../agent-launch/permissions/tui-agent-permission-choice'

export type AutomationLaunchEdit = AutomationLaunchSetupPatch & { legacyOnly?: true }
export type AutomationSourceEdit =
  | { kind: 'arguments'; value: AutomationArgumentEdit }
  | { kind: 'choices'; value: AgentChoicePatch }
  | { kind: 'legacy'; value: string }
  | { kind: 'supplemental'; value: string }

export function encodeAutomationLaunchEdit(
  edit: AutomationLaunchEdit,
  surface: 'chat' | 'terminal'
): AutomationLaunchSetupPatch {
  const { legacyOnly, ...patch } = edit
  return legacyOnly && patch.sources?.legacyArguments !== undefined
    ? { surface, arguments: { kind: 'legacy-extras', value: patch.sources.legacyArguments } }
    : { ...patch, surface }
}

function preferenceEntries(setup: AutomationLaunchSetup): Record<string, string | null> {
  const prefs = setup.launchPreferences
  return {
    ...(prefs?.model !== undefined ? { model: prefs.model } : {}),
    ...(prefs?.permissionMode !== undefined ? { permissionMode: prefs.permissionMode } : {}),
    ...Object.fromEntries(
      Object.entries(prefs?.options ?? {}).map(([key, value]) => [`options.${key}`, value])
    )
  }
}

function writeChoice(patch: AgentChoicePatch, key: string, value: string | null | undefined) {
  if (key === 'model') {
    if (value === undefined) {
      delete patch.model
    } else {
      patch.model = value
    }
  } else if (key === 'permissionMode') {
    if (value === undefined) {
      delete patch.permissionMode
    } else if (value === 'default' || isAgentPermissionChoice(value)) {
      patch.permissionMode = value
    }
  } else {
    patch.options ??= {}
    if (value === undefined) {
      delete patch.options[key.slice(8)]
    } else {
      patch.options[key.slice(8)] = value
    }
  }
}

/** Retirement cuts superseded source carriers; authored replacements are installed afterward. */
export function retireAutomationChoiceSources(
  agent: TuiAgent,
  setup: AutomationLaunchSetup,
  keys: readonly string[]
): AutomationLaunchSetup {
  if (!keys.length) {
    return setup
  }
  const patch: AgentChoicePatch = {}
  for (const key of keys) {
    writeChoice(patch, key, key === 'permissionMode' ? 'default' : null)
  }
  const retired = patchAutomationChoices(agent, setup, patch)
  const preferences = retired.launchPreferences!
  const next: AutomationLaunchPreferences = { ...preferences, options: { ...preferences.options } }
  for (const key of keys) {
    if (key === 'model') {
      delete next.model
    } else if (key === 'permissionMode') {
      delete next.permissionMode
    } else if (next.options) {
      delete next.options[key.slice(8)]
    }
  }
  if (!Object.keys(next.options ?? {}).length) {
    delete next.options
  }
  return { ...retired, launchPreferences: next }
}

function choiceKeysInAgentArgs(agent: TuiAgent, setup: AutomationLaunchSetup): string[] {
  return automationArgumentChoices(agent, setup.agentArgs ?? '').recognized.map(({ key }) =>
    key === 'model' || key === 'permissionMode' ? key : `options.${key}`
  )
}

function sourcesBeforeEdit(
  previous: AutomationLaunchEdit | undefined
): AutomationLaunchSourceEdits {
  const sources = { ...previous?.sources }
  if (previous?.arguments?.kind === 'legacy-extras') {
    sources.legacyArguments = previous.arguments.value
  } else if (previous?.arguments) {
    sources.arguments = previous.arguments
  }
  return sources
}

/** Applies the edit to the setup and to `sources`. `touched` choices are recorded again even when unchanged. */
function applySourceEdit(
  agent: TuiAgent,
  current: AutomationLaunchSetup,
  sources: AutomationLaunchSourceEdits,
  edit: AutomationSourceEdit
): { setup: AutomationLaunchSetup; touched: string[] } {
  switch (edit.kind) {
    case 'arguments': {
      sources.arguments = edit.value
      delete sources.extraAgentArgs
      delete sources.legacyArguments
      const setup = patchAutomationArguments(agent, current, edit.value)
      const touched = choiceKeysInAgentArgs(agent, setup)
      const { launchPreferences } = retireAutomationChoiceSources(agent, setup, touched)
      return { setup: { ...setup, launchPreferences }, touched }
    }
    case 'choices': {
      const { model, permissionMode, options } = edit.value
      return {
        setup: patchAutomationChoices(agent, current, edit.value),
        touched: [
          ...(model === undefined ? [] : ['model']),
          ...(permissionMode === undefined ? [] : ['permissionMode']),
          ...Object.keys(options ?? {}).map((key) => `options.${key}`)
        ]
      }
    }
    case 'supplemental':
      sources.extraAgentArgs = edit.value
      return {
        setup: {
          ...current,
          extraAgentArgs: hasExtraAgentArgs(edit.value) ? edit.value : undefined
        },
        touched: []
      }
    case 'legacy': {
      sources.legacyArguments = edit.value
      // Invalid intermediate text remains pending; absence of parsed spans is not a removal.
      if (
        hasExtraAgentArgs(edit.value) &&
        !parseExtraAgentArgs({ agent, extraAgentArgs: edit.value }).ok
      ) {
        return { setup: current, touched: [] }
      }
      const setup = patchAutomationLegacyArguments(agent, current, edit.value)
      sources.extraAgentArgs = setup.extraAgentArgs ?? ''
      if (sources.arguments) {
        delete sources.legacyArguments
      }
      const remaining = choiceKeysInAgentArgs(agent, setup)
      return {
        setup,
        touched: choiceKeysInAgentArgs(agent, current).filter(
          (key) => (key === 'model' || key === 'options.effort') && !remaining.includes(key)
        )
      }
    }
  }
}

function changedPreferenceKeys(
  before: Record<string, string | null>,
  after: Record<string, string | null>
): string[] {
  return Object.keys({ ...before, ...after }).filter((key) => before[key] !== after[key])
}

function staysLegacyOnly(
  previous: AutomationLaunchEdit | undefined,
  edit: AutomationSourceEdit
): boolean {
  if (edit.kind !== 'legacy') {
    return false
  }
  const { legacyOnly, sources, choices, copy, arguments: prior } = previous ?? {}
  return (
    legacyOnly === true ||
    (!sources && !choices && !copy && (!prior || prior.kind === 'legacy-extras'))
  )
}

export function foldAutomationSourceEdit(
  agent: TuiAgent,
  current: AutomationLaunchSetup,
  previous: AutomationLaunchEdit | undefined,
  edit: AutomationSourceEdit
): { setup: AutomationLaunchSetup; patch: AutomationLaunchEdit } {
  const sources = sourcesBeforeEdit(previous)
  const { setup, touched } = applySourceEdit(agent, current, sources, edit)

  const choices: AgentChoicePatch = {
    ...previous?.choices,
    options: { ...previous?.choices?.options }
  }
  const retired = new Set(sources.retiredChoices)
  const after = preferenceEntries(setup)
  for (const key of new Set([
    ...touched,
    ...changedPreferenceKeys(preferenceEntries(current), after)
  ])) {
    writeChoice(choices, key, after[key])
    if (after[key] === undefined) {
      retired.add(key)
    } else {
      retired.delete(key)
    }
  }
  // Explicit default permission still owns removal of its carrier in the latest record.
  if (edit.kind === 'choices' && edit.value.permissionMode === 'default') {
    choices.permissionMode = 'default'
  }
  if (!Object.keys(choices.options ?? {}).length) {
    delete choices.options
  }

  if (sources.arguments) {
    sources.arguments =
      setup.agentArgs === undefined
        ? { kind: 'inherit' }
        : setup.agentArgs === null
          ? { kind: 'empty' }
          : { kind: 'value', value: setup.agentArgs }
  }
  if (sources.extraAgentArgs !== undefined) {
    sources.extraAgentArgs = setup.extraAgentArgs ?? ''
  }
  sources.retiredChoices = [...retired]

  return {
    setup,
    patch: {
      ...(previous?.copy ? { copy: previous.copy } : {}),
      ...(previous?.surface ? { surface: previous.surface } : {}),
      sources,
      ...(Object.keys(choices).length ? { choices } : {}),
      ...(staysLegacyOnly(previous, edit) ? { legacyOnly: true } : {})
    }
  }
}

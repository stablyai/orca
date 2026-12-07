import {
  requireTuiAutomationAgent,
  type Automation,
  type AutomationAgentId
} from '../automation-definition'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import type { AutomationLaunchSetup, AutomationLaunchSetupPatch } from './automation-launch-types'
import { AutomationLaunchSetupPatch as PatchSchema } from '../../rpc-contract/automations/automation-params'
import { automationCanonicalLaunchSetup } from './automation-canonical-launch-setup'
import {
  automationLaunchInputs,
  patchAutomationChoices,
  patchAutomationArguments
} from './automation-launch-choices'
import {
  automationLegacyArguments,
  editAutomationLegacyArguments
} from './automation-legacy-arguments'
import {
  hasExtraAgentArgs,
  parseExtraAgentArgs
} from '../../agent-launch/startup/automation-extra-agent-args'
import { retireAutomationChoiceSources } from './automation-launch-source-edits'

export function hasModernAutomationLaunchSetup(setup: AutomationLaunchSetup): boolean {
  return setup.launchPreferences !== undefined || setup.agentArgs !== undefined
}

export function applyAutomationLaunchSetupPatch<
  T extends {
    agentId?: AutomationAgentId
    extraAgentArgs?: string
    launchSetupPatch?: AutomationLaunchSetupPatch
  }
>(
  input: T,
  current?: AutomationLaunchSetup & Pick<Automation, 'agentId'>
): Omit<T, 'launchSetupPatch'> & AutomationLaunchSetup {
  const { launchSetupPatch, ...rest } = input
  if (input.extraAgentArgs !== undefined && typeof input.extraAgentArgs !== 'string') {
    throw new Error('Extra agent arguments must be text.')
  }
  const patch = launchSetupPatch === undefined ? undefined : PatchSchema.parse(launchSetupPatch)
  if (patch && input.extraAgentArgs !== undefined) {
    throw new Error('Save automation arguments through one launch setup change.')
  }
  const agent = input.agentId ?? current?.agentId
  if (!agent) {
    throw new Error('Choose an automation agent.')
  }
  const rebind = current !== undefined && agent !== current.agentId
  let setup = current ? automationCanonicalLaunchSetup(current) : {}
  if (rebind) {
    const visible =
      input.extraAgentArgs ??
      (isTuiAgent(current.agentId)
        ? automationLegacyArguments(current.agentId, setup)
        : setup.extraAgentArgs)
    setup = { surface: setup.surface }
    if (
      patch?.arguments === undefined &&
      patch?.copy === undefined &&
      patch?.sources?.arguments === undefined &&
      patch?.sources?.legacyArguments === undefined &&
      patch?.sources?.extraAgentArgs === undefined &&
      hasExtraAgentArgs(visible)
    ) {
      const parsed = parseExtraAgentArgs({
        agent: requireTuiAutomationAgent(agent),
        extraAgentArgs: visible
      })
      if (!parsed.ok) {
        throw new Error(parsed.error)
      }
      setup.extraAgentArgs = visible
    }
  }
  if (patch?.copy) {
    setup = { ...patch.copy }
  }
  if (patch?.surface !== undefined) {
    setup.surface = patch.surface
  }
  const legacy =
    patch?.arguments?.kind === 'legacy-extras' ? patch.arguments.value : input.extraAgentArgs
  if (legacy !== undefined) {
    // Dormant legacy Chat source keeps its existing grammar and never becomes a modern Chat pick;
    // blank extras for non-TUI custom-agent bots clear cleanly without requiring a built-in TUI agent.
    setup =
      (!isTuiAgent(agent) && !hasExtraAgentArgs(legacy)) ||
      (setup.surface === 'chat' && !hasModernAutomationLaunchSetup(setup))
        ? { ...setup, extraAgentArgs: hasExtraAgentArgs(legacy) ? legacy : undefined }
        : editAutomationLegacyArguments(requireTuiAutomationAgent(agent), setup, legacy)
  }
  if (patch?.arguments && patch.arguments.kind !== 'legacy-extras') {
    setup = patchAutomationArguments(requireTuiAutomationAgent(agent), setup, patch.arguments)
  }
  if (patch?.sources) {
    const sources = patch.sources
    const tuiAgent = requireTuiAutomationAgent(agent)
    setup = retireAutomationChoiceSources(tuiAgent, setup, sources.retiredChoices ?? [])
    if (sources.legacyArguments !== undefined) {
      setup = editAutomationLegacyArguments(tuiAgent, setup, sources.legacyArguments)
    }
  }
  if (patch?.choices) {
    setup = patchAutomationChoices(requireTuiAutomationAgent(agent), setup, patch.choices)
  }
  if (patch?.sources?.arguments) {
    setup = patchAutomationArguments(
      requireTuiAutomationAgent(agent),
      setup,
      patch.sources.arguments
    )
  }
  if (patch?.sources?.extraAgentArgs !== undefined) {
    setup = {
      ...setup,
      extraAgentArgs: hasExtraAgentArgs(patch.sources.extraAgentArgs)
        ? patch.sources.extraAgentArgs
        : undefined
    }
  }
  return {
    ...rest,
    surface: setup.surface,
    extraAgentArgs: setup.extraAgentArgs,
    launchPreferences: setup.launchPreferences,
    agentArgs: setup.agentArgs
  }
}

export function automationWithLaunchSetup(automation: Automation): Automation {
  const launchSetup = automationCanonicalLaunchSetup(automation)
  const extraAgentArgs = isTuiAgent(automation.agentId)
    ? automationLegacyArguments(automation.agentId, launchSetup)
    : launchSetup.extraAgentArgs
  return {
    ...automationCanonicalDefinition(automation),
    ...(extraAgentArgs !== undefined ? { extraAgentArgs } : {}),
    launchSetup
  }
}

export function automationTerminalLaunchInputs(automation: Automation) {
  const setup = automationCanonicalLaunchSetup(automation)
  const { agentArgs, sessionOptions } = automationLaunchInputs(
    requireTuiAutomationAgent(automation.agentId),
    setup
  )
  return {
    ...(agentArgs !== undefined ? { agentArgs } : {}),
    ...(sessionOptions ? { sessionOptions } : {}),
    ...(setup.extraAgentArgs ? { extraAgentArgs: setup.extraAgentArgs } : {})
  }
}

export function automationCanonicalDefinition(automation: Automation): Automation {
  const {
    launchSetup: _view,
    surface: _surface,
    extraAgentArgs: _extra,
    launchPreferences: _choices,
    agentArgs: _args,
    ...rest
  } = automation
  return { ...rest, ...automationCanonicalLaunchSetup(automation) }
}

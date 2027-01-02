import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { automationCanonicalLaunchSetup } from './automation-canonical-launch-setup'
import { automationLaunchInputs } from './automation-launch-choices'
import type { Automation } from '../automation-definition'
import {
  EXTRA_AGENT_ARGS_REQUIRE_FRESH_SESSION,
  hasExtraAgentArgs,
  parseExtraAgentArgs
} from '../../agent-launch/startup/automation-extra-agent-args'

/** Stored form of an extras input: the text unchanged, or `undefined` when it holds no extras. */
export function storedExtraAgentArgs(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string') {
    throw new Error('Extra agent arguments must be text.')
  }
  return hasExtraAgentArgs(value) ? value : undefined
}

/** Validates a whole record, so a patch that only enables Reuse still sees stored extras. */
export function assertAutomationExtraAgentArgs(
  automation: Pick<
    Automation,
    | 'agentId'
    | 'extraAgentArgs'
    | 'reuseSession'
    | 'surface'
    | 'launchPreferences'
    | 'agentArgs'
    | 'launchSetup'
  >
): void {
  if (!isTuiAgent(automation.agentId)) {
    return
  }
  const setup = automationCanonicalLaunchSetup(automation)
  // Chat compares its saved options before reuse. Terminal arguments only apply at launch.
  if (setup.surface === 'chat') {
    return
  }
  const views = automationLaunchInputs(automation.agentId, setup)
  // Cleared arguments are stored as null and carry nothing a reused session lacks.
  const consumed = Boolean(setup.agentArgs) || Object.keys(views.sessionOptions ?? {}).length > 0
  if (automation.reuseSession && consumed) {
    throw new Error('Agent launch settings require a fresh session for every run.')
  }
  if (!hasExtraAgentArgs(setup.extraAgentArgs)) {
    return
  }
  if (automation.reuseSession) {
    throw new Error(EXTRA_AGENT_ARGS_REQUIRE_FRESH_SESSION)
  }
  const parsed = parseExtraAgentArgs({
    agent: automation.agentId,
    extraAgentArgs: setup.extraAgentArgs
  })
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
}

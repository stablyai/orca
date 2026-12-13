import type { Automation } from '../automation-definition'
import { normalizeAutomationPrecheck } from './automation-precheck'

/** A command has exactly one established working directory, no chat and no launch step.
 * Recheck on edits and dispatch so an older editor cannot silently change its meaning. */
export function assertAutomationCommand(automation: Automation): void {
  if (automation.command === undefined) {
    return
  }
  const step = normalizeAutomationPrecheck(automation.command)
  const bot = automation.bot
  if (
    !step ||
    step.timeoutSeconds !== automation.command.timeoutSeconds ||
    automation.executionTargetType !== 'local' ||
    automation.schedulerOwner !== 'local_host_service' ||
    automation.workspaceMode !== 'existing' ||
    (!bot && !automation.workspaceId) ||
    automation.createdBy?.kind === 'plugin' ||
    automation.prompt !== '' ||
    automation.precheck ||
    automation.reuseSession ||
    automation.on?.length ||
    automation.once ||
    automation.extraAgentArgs ||
    automation.launchPreferences !== undefined ||
    automation.agentArgs !== undefined ||
    (bot && (bot.runsIn !== 'new' || bot.resultsTo !== 'none' || bot.agentSetup || bot.chat))
  ) {
    throw new Error(
      'A command needs an existing local workspace or bot folder without an agent, event or precheck.'
    )
  }
}

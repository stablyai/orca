import { automationEventKind, hasAutomationSchedule } from '../automation-event-triggers'
import type { Automation, AutomationBotTarget } from './automation-definition'
import { getAutomationRunRepoId } from './history/automation-run-identity'
import type { AutomationOwnerPreconditionSelector } from './ownership/automation-owner-precondition'

function botTarget({ botId, runsIn, chat, agentSetup }: AutomationBotTarget) {
  return {
    botId,
    runsIn,
    ...(runsIn === 'new' && agentSetup ? { agentId: agentSetup.agent } : {}),
    ...(runsIn === 'chat' && chat
      ? { chat: { sessionId: chat.sessionId, homeIfGone: chat.homeIfGone } }
      : {})
  }
}

/** Build from identifiers, never by removing fields from a record. Even chat titles and
 * trigger filters can contain user text. The legacy projectId field is a repository ID. */
export function automationMetadata(row: Automation, owner?: AutomationOwnerPreconditionSelector) {
  const { id, enabled, agentId, bot, runContext, workspaceId, workspaceMode, surface } = row
  const { rrule, timezone, dtstart, nextRunAt } = row
  return {
    id,
    enabled,
    agentId,
    owner,
    ...(hasAutomationSchedule(row) ? { schedule: { rrule, timezone, dtstart, nextRunAt } } : {}),
    ...(row.on
      ? { on: row.on.flatMap(({ source, event }) => automationEventKind(source, event) ?? []) }
      : {}),
    ...(row.once ? { once: { by: row.once.by } } : {}),
    ...(bot
      ? { bot: botTarget(bot) }
      : {
          surface,
          workspaceMode,
          workspaceId,
          repoId: getAutomationRunRepoId(row),
          projectId: runContext?.projectId,
          hostId: runContext?.hostId,
          projectHostSetupId: runContext?.projectHostSetupId
        })
  }
}

export type AutomationMetadata = ReturnType<typeof automationMetadata>

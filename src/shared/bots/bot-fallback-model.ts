import type { Bot } from '../bot-types'
import type { AgentSessionRecord } from '../agent-session/lifecycle/agent-session-record'
import { botOfHomeWorkspace } from './bot-homes'

/** The fallback model of the bot whose home the chat lives in; a chat on another agent has none. */
export function botFallbackModel(
  bots: readonly Pick<Bot, 'folderWorkspaceId' | 'agent' | 'fallbackModel'>[],
  record: Pick<AgentSessionRecord, 'provider' | 'location'>
): string | undefined {
  const bot = botOfHomeWorkspace(bots, record.location.workspaceId)
  return bot?.agent === record.provider ? bot.fallbackModel : undefined
}

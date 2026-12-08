import type { BotAgent } from '../bot-types'
import type { BotGroup, BotGroupMember } from './bot-group-record-schema'

/** Where a bot's active model in a group room came from. */
export type BotModelSource = 'group' | 'bot' | 'default' | 'agent-default'

export type BotGroupMemberModelInfo = {
  botId: string
  botName: string
  agent: BotAgent
  sessionId: string
  overrideModel: string | null
  botModel: string | null
  sessionModel: string | null
  effectiveModel: string | null
  source: BotModelSource
}

export type BotGroupModelsResult = {
  groupId: string
  groupName: string
  threadId: string | null
  members: BotGroupMemberModelInfo[]
}

export type BotGroupSetModelResult = {
  group: BotGroup
  member: BotGroupMember
  effectiveModel: string | null
  source: BotModelSource
}

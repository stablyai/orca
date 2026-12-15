import { BotNameSchema, type Bot } from '../bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import type { BotGroup, BotGroupReplyMode } from './bot-group'
import { botGroupMissing } from './bot-group-pick'
import { botLaunchFromChoices } from './bot-launch'

export type BotTeamReuseInput = {
  bots: readonly Pick<Bot, 'id' | 'name' | 'agent' | 'launch' | 'projectId' | 'hostId'>[]
  groups: readonly Pick<
    BotGroup,
    'id' | 'name' | 'hostId' | 'members' | 'remoteMembers' | 'replyMode'
  >[]
  sourceProjectId: string
  targetProjectId: string
  prefix: string
  botIds?: readonly string[]
  groupIds?: readonly string[]
}

export type BotTeamReuseProblem = {
  kind:
    | 'missing-project'
    | 'same-project'
    | 'missing-prefix'
    | 'no-bots'
    | 'unknown-selection'
    | 'invalid-name'
    | 'name-taken'
  name?: string
}

type TeamGroup = {
  sourceId: string
  name: string
  botIds: string[]
  replyMode: BotGroupReplyMode
}

export type BotTeamReusePlan = {
  bots: (Pick<Bot, 'name' | 'agent' | 'launch'> & { sourceId: string; projectId: string })[]
  groups: TeamGroup[]
  problems: BotTeamReuseProblem[]
}

export function planBotTeamReuse(input: BotTeamReuseInput): BotTeamReusePlan {
  const { sourceProjectId, targetProjectId } = input
  const prefix = input.prefix.trim()
  const problems: BotTeamReuseProblem[] = []
  if (!sourceProjectId || !targetProjectId) {
    problems.push({ kind: 'missing-project' })
  } else if (sourceProjectId === targetProjectId) {
    problems.push({ kind: 'same-project' })
  }
  if (!prefix) {
    problems.push({ kind: 'missing-prefix' })
  }

  const names = new Set<string>()
  for (const { name } of input.bots) {
    names.add(name.trim().toLowerCase())
  }
  for (const { name } of input.groups) {
    names.add(name.trim().toLowerCase())
  }
  function prefixed(name: string): string {
    if (!prefix) {
      return name
    }
    const result = `${prefix} · ${name}`
    const key = result.toLowerCase()
    if (!BotNameSchema.safeParse(result).success) {
      problems.push({ kind: 'invalid-name', name: result })
    } else if (names.has(key)) {
      problems.push({ kind: 'name-taken', name: result })
    }
    names.add(key)
    return result
  }

  const selectedBots = input.botIds && new Set(input.botIds)
  const selectedGroups = input.groupIds && new Set(input.groupIds)
  const members = new Set<string>()
  const bots: BotTeamReusePlan['bots'] = []
  for (const bot of input.bots) {
    if (
      bot.hostId !== LOCAL_EXECUTION_HOST_ID ||
      !sourceProjectId ||
      bot.projectId !== sourceProjectId ||
      (selectedBots && !selectedBots.has(bot.id))
    ) {
      continue
    }
    members.add(bot.id)
    const launch = bot.launch && botLaunchFromChoices(bot.launch)
    bots.push({
      sourceId: bot.id,
      name: prefixed(bot.name),
      projectId: targetProjectId,
      agent: bot.agent,
      ...(launch && { launch })
    })
  }
  if (bots.length === 0) {
    problems.push({ kind: 'no-bots' })
  }

  const groups: TeamGroup[] = []
  for (const group of input.groups) {
    if (
      group.hostId !== LOCAL_EXECUTION_HOST_ID ||
      group.remoteMembers?.length ||
      (selectedGroups && !selectedGroups.has(group.id))
    ) {
      continue
    }
    // Never recreate a subset of a room or hand its replies to a different bot.
    const botIds = group.members.map(({ botId }) => botId)
    const { replyMode } = group
    if (
      botGroupMissing(botIds.length, group.name, false) ||
      !botIds.every((id) => members.has(id)) ||
      new Set(botIds).size !== botIds.length ||
      (replyMode.kind === 'bot' && !botIds.includes(replyMode.botId))
    ) {
      continue
    }
    groups.push({
      sourceId: group.id,
      name: prefixed(group.name),
      botIds,
      replyMode: { ...replyMode }
    })
  }
  if (
    (selectedBots && selectedBots.size !== bots.length) ||
    (selectedGroups && selectedGroups.size !== groups.length)
  ) {
    problems.push({ kind: 'unknown-selection' })
  }
  return { bots, groups, problems }
}

export function remapTeamGroup(
  group: TeamGroup,
  newBotIds: ReadonlyMap<string, string>
): Omit<TeamGroup, 'sourceId'> | null {
  const botIds: string[] = []
  for (const id of group.botIds) {
    const newId = newBotIds.get(id)
    if (!newId || newBotIds.has(newId) || botIds.includes(newId)) {
      return null
    }
    botIds.push(newId)
  }
  const { name, replyMode } = group
  if (replyMode.kind !== 'bot') {
    return { name, botIds, replyMode }
  }
  const botId = newBotIds.get(replyMode.botId)
  return botId && botIds.includes(botId)
    ? { name, botIds, replyMode: { kind: 'bot', botId } }
    : null
}

// Chat-app capability summaries and Discord / local desktop rows for `orca bot connectors`.
import { botDiscordServers, type Bot } from '../../bot-types'
import { botIsInTeams, CHAT_APPS } from '../../connectors/chat-app-registry'
import type {
  BotConnectorService,
  CloudSource,
  CloudSourceVerb,
  LocalChatConnectorState
} from './bot-connectors-view'

const INTERNAL_CAPABILITY_VERBS: ReadonlySet<string> = new Set(['capabilities', 'places', 'reply'])

export function summarizeCapabilities(verbs?: Readonly<Record<string, CloudSourceVerb>>): {
  verbs?: string[]
  restrictions?: string[]
} {
  if (!verbs) {
    return {}
  }
  const usable: string[] = []
  const restrictions: string[] = []
  for (const [verb, entry] of Object.entries(verbs)) {
    if (INTERNAL_CAPABILITY_VERBS.has(verb)) {
      continue
    }
    if (entry.status === 'yes' || entry.status === 'partial') {
      usable.push(verb)
      if (entry.status === 'partial' && entry.reason) {
        restrictions.push(`${verb}: ${entry.reason}`)
      }
    }
  }
  return {
    ...(usable.length > 0 ? { verbs: usable } : {}),
    ...(restrictions.length > 0 ? { restrictions } : {})
  }
}

export function formatCapabilityDetail(
  verbs?: readonly string[],
  restrictions?: readonly string[]
): string | undefined {
  const parts: string[] = []
  if (verbs?.length) {
    parts.push(`Actions: ${verbs.join(', ')}`)
  }
  if (restrictions?.length) {
    parts.push(restrictions.join('; '))
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
}

export function chatAppConnectorServices(
  bot: Partial<Pick<Bot, 'discordServers' | 'teamsCompanies'>>,
  local: { cloudFailure?: string; localChat?: readonly LocalChatConnectorState[] },
  cloud?: readonly CloudSource[]
): BotConnectorService[] {
  const hasDiscord = botDiscordServers({ discordServers: bot.discordServers }).length > 0
  const cloudDiscord = cloud?.find((entry) => entry.source === 'discord')
  const discordCaps = cloudDiscord ? summarizeCapabilities(cloudDiscord.verbs) : {}
  const discordDetail =
    formatCapabilityDetail(discordCaps.verbs, discordCaps.restrictions) ??
    (cloudDiscord ? 'replies in waking chats' : undefined)
  const discordServices: BotConnectorService[] =
    hasDiscord || cloudDiscord
      ? [
          {
            source: 'discord',
            tool: CHAT_APPS.discord.command
              ? `orca ${CHAT_APPS.discord.command}`
              : 'orca bot reply',
            actsAs: 'bot',
            signedIn: cloudDiscord !== undefined || (hasDiscord && cloud !== undefined),
            ...(hasDiscord && cloud === undefined
              ? {
                  connectionUnknown: true as const,
                  gap: local.cloudFailure ?? 'unavailable (cloud offline)'
                }
              : {}),
            wakes: hasDiscord || cloudDiscord !== undefined,
            ...(discordCaps.verbs ? { verbs: discordCaps.verbs } : {}),
            ...(discordCaps.restrictions ? { restrictions: discordCaps.restrictions } : {}),
            ...(discordDetail ? { detail: discordDetail } : {})
          }
        ]
      : []
  const localServices: BotConnectorService[] = (local.localChat ?? []).map((entry) => {
    const detail = entry.detail ?? formatCapabilityDetail(entry.verbs, entry.restrictions)
    return {
      source: entry.source,
      ...(entry.name ? { name: entry.name } : {}),
      tool: entry.tool,
      actsAs: entry.actsAs,
      signedIn: entry.available,
      ...(!entry.available && entry.unavailableReason ? { gap: entry.unavailableReason } : {}),
      wakes: entry.available,
      ...(entry.verbs?.length ? { verbs: [...entry.verbs] } : {}),
      ...(entry.restrictions?.length ? { restrictions: [...entry.restrictions] } : {}),
      ...(detail ? { detail } : {})
    }
  })
  const teamsServices: BotConnectorService[] = botIsInTeams(bot)
    ? [
        {
          source: 'teams',
          tool: `orca ${CHAT_APPS.teams.command}`,
          actsAs: 'bot',
          signedIn: true,
          wakes: true,
          detail: 'reads and posts in channels, replies in waking chats'
        }
      ]
    : []
  return [...discordServices, ...teamsServices, ...localServices]
}

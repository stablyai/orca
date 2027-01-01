// Typed registry of chat apps shared by the CLI engine, host routing, discovery, and bot rules.
import {
  botDiscordServers,
  botLarkApps,
  botSlackApps,
  botTelegramBots,
  type Bot
} from '../bot-types'
import {
  CONNECTOR_CLOUD_DISCORD_POST_FEATURE,
  CONNECTOR_CLOUD_TEAMS_FEATURE
} from '../connector-cloud-features'
import type { CoreChatVerb } from './connector-action-metadata'
import type { ConnectorActionVerb } from '../connector-action-contract'
import { parseLinearIssueInput } from '../linear/links'
import { isPluginRef } from './plugin-chat-accounts'
import {
  CONNECTOR_SOURCE_NAMES,
  CONNECTOR_SOURCES,
  type ConnectorSource
} from './external-conversation-link'

export { isLocalChatAppSource, type LocalChatAppSource } from './external-conversation-link'
export { CORE_CHAT_VERBS, type CoreChatVerb } from './connector-action-metadata'

export const CHAT_APP_SOURCES = [
  'slack',
  'discord',
  'lark',
  'telegram',
  'imessage',
  'teams',
  'wecom'
] as const
export type ChatAppSource = (typeof CHAT_APP_SOURCES)[number]

type ChatAppDescriptor = {
  readonly source: ChatAppSource
  readonly label: string
  /** Top-level `orca <command>` name once its CLI is registered; null when unavailable or owner-only. */
  readonly command: string | null
  /** CLI verbs advertised in per-bot rules, look-around reads, and cross-app refusal hints.
   *  May include app-specific extra verbs (e.g. WeCom `tools` and `call`). */
  readonly verbs?: readonly (CoreChatVerb | Extract<ConnectorActionVerb, 'tools' | 'call'>)[]
  /** What Orca Cloud must list before a run's results can go to one of its channels. */
  readonly resultsFeature?: string
  /** True when the app is strictly paired-owner-only via `orca bot post --to owner`. */
  readonly ownerOnly?: true
  /** True while the cloud switches the app on per account: its command stays out of help and lists, and
   *  only an assistant that is in the app is told of it. */
  readonly byAccount?: true
}

export const CHAT_APPS: Readonly<Record<ChatAppSource, ChatAppDescriptor>> = {
  slack: {
    source: 'slack',
    label: CONNECTOR_SOURCE_NAMES.slack,
    command: 'slack',
    verbs: ['find', 'check', 'read', 'post', 'react', 'edit', 'delete']
  },
  discord: {
    source: 'discord',
    label: CONNECTOR_SOURCE_NAMES.discord,
    command: 'discord',
    verbs: ['read'],
    resultsFeature: CONNECTOR_CLOUD_DISCORD_POST_FEATURE
  },
  lark: {
    source: 'lark',
    label: CONNECTOR_SOURCE_NAMES.lark,
    command: 'lark',
    verbs: ['find', 'read', 'post', 'react']
  },
  telegram: {
    source: 'telegram',
    label: CONNECTOR_SOURCE_NAMES.telegram,
    command: 'telegram',
    verbs: ['find', 'post']
  },
  imessage: {
    source: 'imessage',
    label: CONNECTOR_SOURCE_NAMES.imessage,
    command: null,
    ownerOnly: true
  },
  teams: {
    source: 'teams',
    label: CONNECTOR_SOURCE_NAMES.teams,
    command: 'teams',
    verbs: ['find', 'read', 'post', 'react'],
    resultsFeature: CONNECTOR_CLOUD_TEAMS_FEATURE,
    byAccount: true
  },
  wecom: {
    source: 'wecom',
    label: CONNECTOR_SOURCE_NAMES.wecom,
    command: 'wecom',
    verbs: ['find', 'post', 'attach', 'tools', 'call']
  }
}

const CHAT_APP_SET: ReadonlySet<string> = new Set(CHAT_APP_SOURCES)

export function isChatAppSource(value: string): value is ChatAppSource {
  return CHAT_APP_SET.has(value)
}

/** Chat apps whose top-level `orca <command>` CLI everybody has. */
export function availableChatAppCommands(): ChatAppDescriptor[] {
  return CHAT_APP_SOURCES.map((source) => CHAT_APPS[source]).filter(
    (app) => app.command !== null && !app.byAccount
  )
}

const URL_SOURCE_PATTERNS: readonly (readonly [RegExp, ConnectorSource])[] = [
  [/^https?:\/\/(?:[\w-]+\.)*slack\.com\//i, 'slack'],
  [/^https?:\/\/(?:www\.|ptb\.|canary\.)?discord(?:app)?\.com\/channels\//i, 'discord'],
  [/^https?:\/\/(?:[\w-]+\.)*(?:feishu\.cn|larksuite\.com|larkoffice\.com)\//i, 'lark'],
  [/^https?:\/\/t\.me\//i, 'telegram'],
  // Channels alone: Teams also has links to meetings and files.
  [/^https?:\/\/teams\.(?:microsoft\.com|cloud\.microsoft)\/l\/channel\//i, 'teams'],
  [/^https?:\/\/(?:www\.)?github\.com\//i, 'github'],
  [/^https?:\/\/(?:www\.)?linear\.app\//i, 'linear']
]
// "teams:" also starts ordinary titles: only a ref naming a company counts as Teams.
const TEAMS_REF = /^teams:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?::|$)/
const GITHUB_ISSUE_SHORTHAND = /^[\w.-]+\/[\w.-]+#\d+$/

/** Identifies a connector source only from an explicit `<source>:` prefix or URL (never bare names). */
export function explicitRefSourceOf(input: string): ConnectorSource | null {
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }
  const colon = trimmed.indexOf(':')
  if (colon > 0) {
    const prefix = trimmed.slice(0, colon)
    const matched = CONNECTOR_SOURCES.find((source) => source === prefix)
    const isRef =
      matched === 'teams' ? TEAMS_REF.test(trimmed) : matched !== 'plugin' || isPluginRef(trimmed)
    if (matched && isRef) {
      return matched
    }
  }
  for (const [pattern, source] of URL_SOURCE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return source
    }
  }
  return null
}

/** Identifies the connector source named by a ref, URL, or unambiguous GitHub/Linear shorthand; null for bare names. */
export function refSourceOf(input: string): ConnectorSource | null {
  const explicit = explicitRefSourceOf(input)
  if (explicit) {
    return explicit
  }
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }
  if (GITHUB_ISSUE_SHORTHAND.test(trimmed)) {
    return 'github'
  }
  // Upper-case Linear key (ENG-42, 4K-12); lower-case word-number may be a channel name.
  if (parseLinearIssueInput(trimmed)?.identifier === trimmed) {
    return 'linear'
  }
  return null
}

type WrongSourceRefusal = {
  readonly code: 'invalid_argument' | 'wrong_source'
  readonly message: string
}

/** Refusal when a ref or link belongs to another app; preserves base `invalid_argument` for GitHub/Linear.
 *  `findsNames`: input may be a name, and a channel or workspace may be called ENG-42, never acme/api#17. */
export function wrongSourceRefusal(
  expected: ConnectorSource,
  input: string | undefined,
  options?: { explicitOnly?: boolean; findsNames?: boolean }
): WrongSourceRefusal | null {
  if (input === undefined) {
    return null
  }
  const explicit = explicitRefSourceOf(input)
  const detected = options?.explicitOnly ? explicit : refSourceOf(input)
  const isName = options?.findsNames && !explicit && detected === 'linear'
  if (!detected || detected === expected || isName) {
    return null
  }
  const expectedLabel = CONNECTOR_SOURCE_NAMES[expected]
  const expectedCommand =
    isChatAppSource(expected) && CHAT_APPS[expected].command
      ? `\`orca ${CHAT_APPS[expected].command}\``
      : expectedLabel
  if (detected === 'github' || detected === 'linear') {
    return {
      code: 'invalid_argument',
      message: `${expectedCommand} works only in ${expectedLabel}. On GitHub use \`gh\`, on Linear \`orca linear\`; to answer where you were woken, \`orca bot reply\`.`
    }
  }
  const detectedLabel = CONNECTOR_SOURCE_NAMES[detected]
  const article = /^[aeiou]/i.test(detectedLabel) ? 'an' : 'a'
  const detectedApp = isChatAppSource(detected) ? CHAT_APPS[detected] : null
  const nextStep =
    detectedApp?.command && !detectedApp.byAccount
      ? detectedApp.verbs?.includes('read')
        ? ` Use \`orca ${detectedApp.command} read <ref>\` to verify the destination.`
        : ` Use \`orca ${detectedApp.command} find\` to verify the destination.`
      : detectedApp?.ownerOnly
        ? ' Use `orca bot post --to owner` for a paired owner DM.'
        : ' Run `orca bot connectors` to see available commands.'
  return {
    code: 'wrong_source',
    message: `That is ${article} ${detectedLabel} ref. ${expectedCommand} works only in ${expectedLabel}. Nothing sent.${nextStep}`
  }
}

export type BotChatAppLinks = Partial<
  Pick<
    Bot,
    | 'id'
    | 'slack'
    | 'slackApps'
    | 'discordServers'
    | 'larkApps'
    | 'telegramBots'
    | 'teamsCompanies'
    | 'wecomBots'
  >
>

/** Whether people can ask the bot in Teams, as last saved here. */
export const botIsInTeams = (bot: Partial<Pick<Bot, 'teamsCompanies'>>): boolean =>
  (bot.teamsCompanies ?? []).some(({ state }) => state === 'installed' || state === 'published')

/** Connected chat apps for one bot from synchronous trusted host metadata (zero network calls). */
export function botConnectedChatApps(
  bot: BotChatAppLinks,
  /** What the host knows beside the record. A company stays saved when Teams is switched off again, so
   *  it counts only while the cloud lists Teams. */
  options?: { imessageBotId?: string | null; cloudHasTeams?: boolean }
): ChatAppSource[] {
  const connected: ChatAppSource[] = []
  if (botSlackApps({ slack: bot.slack ?? null, slackApps: bot.slackApps }).length > 0) {
    connected.push('slack')
  }
  if (botDiscordServers({ discordServers: bot.discordServers }).length > 0) {
    connected.push('discord')
  }
  if (botLarkApps({ larkApps: bot.larkApps }).length > 0) {
    connected.push('lark')
  }
  if (botTelegramBots({ telegramBots: bot.telegramBots }).length > 0) {
    connected.push('telegram')
  }
  if ((bot.wecomBots?.length ?? 0) > 0) {
    connected.push('wecom')
  }
  if (options?.cloudHasTeams && botIsInTeams(bot)) {
    connected.push('teams')
  }
  if (options?.imessageBotId && bot.id && options.imessageBotId === bot.id) {
    connected.push('imessage')
  }
  return connected
}

/** The connected chat apps whose channels or groups a bot's results can go to. One of Orca Cloud's counts by
 *  its saved link, as only the host can tell whether the cloud takes posts there. */
export function botResultApps(bot: BotChatAppLinks): ChatAppSource[] {
  return botConnectedChatApps(bot, { cloudHasTeams: true }).filter((app) => {
    const { verbs, resultsFeature } = CHAT_APPS[app]
    return resultsFeature !== undefined || verbs?.includes('post')
  })
}

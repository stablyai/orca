// Typed registry of chat apps shared by the CLI engine, host routing, discovery, and bot rules.
import {
  botDiscordServers,
  botLarkApps,
  botSlackApps,
  botTelegramBots,
  type Bot
} from '../bot-types'
import { parseLinearIssueInput } from '../linear/links'
import {
  CONNECTOR_SOURCE_NAMES,
  CONNECTOR_SOURCES,
  type ConnectorSource
} from './external-conversation-link'

export const CLOUD_CHAT_APP_SOURCES = ['slack', 'discord'] as const
export const LOCAL_CHAT_APP_SOURCES = ['lark', 'telegram', 'imessage'] as const
export type LocalChatAppSource = (typeof LOCAL_CHAT_APP_SOURCES)[number]
export const CHAT_APP_SOURCES = [...CLOUD_CHAT_APP_SOURCES, ...LOCAL_CHAT_APP_SOURCES] as const
export type ChatAppSource = (typeof CHAT_APP_SOURCES)[number]
export type ChatAppDeliveryHome = 'cloud' | 'local'

export const CORE_CHAT_VERBS = [
  'find',
  'check',
  'read',
  'post',
  'attach',
  'react',
  'edit',
  'delete'
] as const
export type CoreChatVerb = (typeof CORE_CHAT_VERBS)[number]

export type ChatAppDescriptor = {
  readonly source: ChatAppSource
  readonly label: string
  readonly home: ChatAppDeliveryHome
  /** Top-level `orca <command>` name once its CLI is registered; null when unavailable or owner-only. */
  readonly command: string | null
  /** True when the app is strictly paired-owner-only via `orca bot post --to owner`. */
  readonly ownerOnly?: true
}

export const CHAT_APPS: Readonly<Record<ChatAppSource, ChatAppDescriptor>> = {
  slack: { source: 'slack', label: CONNECTOR_SOURCE_NAMES.slack, home: 'cloud', command: 'slack' },
  discord: {
    source: 'discord',
    label: CONNECTOR_SOURCE_NAMES.discord,
    home: 'cloud',
    command: null
  },
  lark: { source: 'lark', label: CONNECTOR_SOURCE_NAMES.lark, home: 'local', command: null },
  telegram: {
    source: 'telegram',
    label: CONNECTOR_SOURCE_NAMES.telegram,
    home: 'local',
    command: null
  },
  imessage: {
    source: 'imessage',
    label: CONNECTOR_SOURCE_NAMES.imessage,
    home: 'local',
    command: null,
    ownerOnly: true
  }
}

const CHAT_APP_SET: ReadonlySet<string> = new Set(CHAT_APP_SOURCES)
const LOCAL_CHAT_APP_SET: ReadonlySet<string> = new Set(LOCAL_CHAT_APP_SOURCES)

export function isChatAppSource(value: string): value is ChatAppSource {
  return CHAT_APP_SET.has(value)
}

export function isLocalChatAppSource(value: string): value is LocalChatAppSource {
  return LOCAL_CHAT_APP_SET.has(value)
}

export function chatAppDeliveryHome(source: string): ChatAppDeliveryHome {
  return LOCAL_CHAT_APP_SET.has(source) ? 'local' : 'cloud'
}

/** Chat apps that currently expose a top-level `orca <command>` CLI. */
export function availableChatAppCommands(): ChatAppDescriptor[] {
  return CHAT_APP_SOURCES.map((source) => CHAT_APPS[source]).filter((app) => app.command !== null)
}

const URL_SOURCE_PATTERNS: readonly (readonly [RegExp, ConnectorSource])[] = [
  [/^https?:\/\/[\w.-]*slack\.com\//i, 'slack'],
  [/^https?:\/\/(?:www\.|ptb\.|canary\.)?discord(?:app)?\.com\/channels\//i, 'discord'],
  [/^https?:\/\/[\w.-]*(?:feishu\.cn|larksuite\.com|larkoffice\.com)\//i, 'lark'],
  [/^https?:\/\/t\.me\//i, 'telegram'],
  [/^https?:\/\/github\.com\//i, 'github'],
  [/^https?:\/\/linear\.app\//i, 'linear']
]
const GITHUB_ISSUE_SHORTHAND = /^[\w.-]+\/[\w.-]+#\d+$/

/** Identifies the connector source explicitly named by a ref, URL, or unambiguous shorthand; null for bare names. */
export function refSourceOf(input: string): ConnectorSource | null {
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }
  const colon = trimmed.indexOf(':')
  if (colon > 0) {
    const prefix = trimmed.slice(0, colon)
    const matched = CONNECTOR_SOURCES.find((source) => source === prefix)
    if (matched) {
      return matched
    }
  }
  for (const [pattern, source] of URL_SOURCE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return source
    }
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

/** Plain refusal when a ref, link, or workspace belongs to another app; null when allowed or bare. */
export function wrongSourceRefusal(
  expected: ConnectorSource,
  input: string | undefined
): string | null {
  if (input === undefined) {
    return null
  }
  const detected = refSourceOf(input)
  if (!detected || detected === expected) {
    return null
  }
  const expectedLabel = CONNECTOR_SOURCE_NAMES[expected]
  const expectedCommand =
    isChatAppSource(expected) && CHAT_APPS[expected].command
      ? `\`orca ${CHAT_APPS[expected].command}\``
      : expectedLabel
  if (detected === 'github' || detected === 'linear') {
    return `${expectedCommand} works only in ${expectedLabel}. Nothing sent. On GitHub use \`gh\`, on Linear \`orca linear\`; to answer where you were woken, \`orca bot reply\`.`
  }
  const detectedLabel = CONNECTOR_SOURCE_NAMES[detected]
  const article = /^[aeiou]/i.test(detectedLabel) ? 'an' : 'a'
  const detectedApp = isChatAppSource(detected) ? CHAT_APPS[detected] : null
  const nextStep = detectedApp?.command
    ? ` Use \`orca ${detectedApp.command} read <ref>\` to verify the destination.`
    : detectedApp?.ownerOnly
      ? ' Use `orca bot post --to owner` for a paired owner DM.'
      : ' Run `orca bot connectors` to see available commands.'
  return `That is ${article} ${detectedLabel} ref. ${expectedCommand} works only in ${expectedLabel}. Nothing sent.${nextStep}`
}

export type BotChatAppLinks = Partial<
  Pick<Bot, 'id' | 'slack' | 'slackApps' | 'discordServers' | 'larkApps' | 'telegramBots'>
>

/** Connected chat apps for one bot from synchronous trusted host metadata (zero network calls). */
export function botConnectedChatApps(
  bot: BotChatAppLinks,
  options?: { imessageBotId?: string | null }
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
  if (options?.imessageBotId && bot.id && options.imessageBotId === bot.id) {
    connected.push('imessage')
  }
  return connected
}

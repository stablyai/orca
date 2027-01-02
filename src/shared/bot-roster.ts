// The bots on this computer as another bot sees them: what each is for, where it is linked, and the
// address that mails it.
import type { BotWorkChoices } from './bots/settings/bot-work-choices'
import type { BotWorkChoiceTexts } from './bots/settings/bot-work-choice-texts'
import {
  botDiscordServers,
  botLarkApps,
  botLarkServiceName,
  botLinearWorkspaces,
  botSlackApps,
  botTeamsCompanies,
  botPluginAccounts,
  botTelegramBots,
  botTelegramHandle,
  type Bot,
  type BotAgent
} from './bot-types'
import { soulDescription } from './bot-soul'
import {
  quotePosixDoubleQuotedUnlessPlain,
  quotePosixShellUnlessPlainNoAt
} from './shell/launch/shell-argument-quoting'
import { stripAnsiEscapeSequences } from './terminal/protocol/escape/ansi-escape-sequences'
import { foldSearchText } from './locale-lowercase-index'
import { isSafeDisplayText, toSafeDisplayLine } from './text/display-text-safety'

/** `--to bot:<name>` or `--to bot:<id>` mails that bot. */
export const BOT_ADDRESS_PREFIX = 'bot:'

export const BOT_SPECIALTY_MAX_LENGTH = 120

/** Safe plain bot/entity id shape (matches UUIDs and mention tokens). */
export const PLAIN_BOT_ID_PATTERN = /^[\w-]{1,100}$/

export type BotRosterEntry = {
  id: string
  name: string
  agent: BotAgent
  paused: boolean
  /** Absent on older hosts; null means the bot has no picture. */
  avatar?: Bot['avatar']
  avatarColor?: Bot['avatarColor']
  avatarOutfit?: Bot['avatarOutfit']
  avatarRevision?: Bot['avatarRevision']
  avatarRevisionEpoch?: Bot['avatarRevisionEpoch']
  /** SOUL.md's first paragraph, cut to about 120 characters; null until the bot is set up. */
  specialty: string | null
  /** The places its connectors are linked to; linked is not proof the app is installed there. */
  linked: string[]
  /** True for the bot whose chat asked. */
  self?: true
  /** How it works, on the entry of the bot whose chat asked; absent from an older host. */
  choices?: BotWorkChoices
  /** Its chats that take mail; `current` is the asking chat, on the caller's own entry. */
  chats?: { count: number; home: boolean; current?: { home: boolean; title: string | null } }
  /** The paired server it runs on, for a bot on another computer: its name, and what `--on` takes. */
  server?: BotRosterServer
  /** Who shared it with this account, for an agent of someone else's. */
  sharedBy?: string
}

/** A paired server as a roster names it; `on` is its name, or its id where two share the name. */
export type BotRosterServer = { name: string; on: string }

/** What sends to the bot: `--to bot:<name>`, after `--on <server>` for a bot on another computer. */
export function botSendTarget(address: string, server?: BotRosterServer): string {
  return server
    ? `--on ${quotePosixShellUnlessPlainNoAt(server.on)} --to ${address}`
    : `--to ${address}`
}

/** The name in `bot:<name>`, or null for any other address. */
export function parseBotAddress(address: string): string | null {
  if (!address.toLowerCase().startsWith(BOT_ADDRESS_PREFIX)) {
    return null
  }
  const name = address.slice(BOT_ADDRESS_PREFIX.length).trim()
  return name || null
}

/** The bot an address names, by id or by name in any case. */
export function botOfAddress<B extends Pick<Bot, 'id' | 'name'>>(
  bots: readonly B[],
  name: string
): B | null {
  const key = name.toLowerCase()
  return (
    bots.find((bot) => bot.id === name) ??
    bots.find((bot) => bot.name.toLowerCase() === key) ??
    null
  )
}

/** The bot a person typed, also matching look-alike quotes, sigmas and Turkish i. Two that match are refused. */
export function botOfTypedName<B extends Pick<Bot, 'id' | 'name'>>(
  bots: readonly B[],
  typed: string
): B | null {
  const exact = botOfAddress(bots, typed)
  if (exact) {
    return exact
  }
  const key = foldSearchText(typed)
  const folded = bots.filter((bot) => foldSearchText(bot.name) === key)
  return folded.length === 1 ? folded[0]! : null
}

/** `bot:<name>` as a shell argument. */
export function botAddressArgument(name: string): string {
  return quotePosixDoubleQuotedUnlessPlain(`${BOT_ADDRESS_PREFIX}${name}`)
}

// Characters that break out of or expand inside PowerShell/cmd double-quoted strings or markdown code spans.
const CROSS_SHELL_DOUBLE_QUOTE_UNSAFE = /["$`%\u201C\u201D\u201E]|\\(?=["$`\\]|$)/

/**
 * A remote/paired bot as a command names it: by name when the quoted name pastes identically into
 * POSIX sh and PowerShell without expansion or breakout, otherwise by its safe `bot:<id>`.
 */
export function pairedBotAddressArgument(bot: { id: string; name: string }): string {
  const safeName =
    bot.name.length > 0 &&
    isSafeDisplayText(bot.name) &&
    bot.name === bot.name.trim() &&
    !CROSS_SHELL_DOUBLE_QUOTE_UNSAFE.test(bot.name)
  return safeName ? botAddressArgument(bot.name) : `${BOT_ADDRESS_PREFIX}${bot.id}`
}

/** What a bot is for, from SOUL.md: its description, cut at a word near the cap. */
export function soulSpecialty(soul: string | null): string | null {
  const description = soul ? soulDescription(soul) : null
  // Whole characters, so a cut never splits one.
  const chars = description ? Array.from(description.replace(/\p{Cc}/gu, ' ')) : []
  if (!description || chars.length <= BOT_SPECIALTY_MAX_LENGTH) {
    return description ? chars.join('') : null
  }
  const cut = chars.slice(0, BOT_SPECIALTY_MAX_LENGTH - 1).join('')
  const space = cut.lastIndexOf(' ')
  return `${(space > BOT_SPECIALTY_MAX_LENGTH / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/** A bot's line in the list, but for what it is for, which is read from its home. */
export function botRosterFields(
  bot: Pick<
    Bot,
    | 'id'
    | 'name'
    | 'agent'
    | 'paused'
    | 'slack'
    | 'slackApps'
    | 'linear'
    | 'linearWorkspaces'
    | 'github'
    | 'discordServers'
    | 'teamsCompanies'
    | 'telegramBots'
    | 'larkApps'
    | 'pluginAccounts'
  > &
    Partial<
      Pick<
        Bot,
        'avatar' | 'avatarColor' | 'avatarOutfit' | 'avatarRevision' | 'avatarRevisionEpoch'
      >
    >
): Omit<BotRosterEntry, 'specialty'> {
  return {
    id: bot.id,
    name: bot.name,
    agent: bot.agent,
    paused: bot.paused,
    avatar: bot.avatar,
    avatarColor: bot.avatarColor,
    avatarOutfit: bot.avatarOutfit,
    avatarRevision: bot.avatarRevision,
    avatarRevisionEpoch: bot.avatarRevisionEpoch,
    linked: botLinkedPlaces(bot)
  }
}

/** Where a bot's connectors are linked, by the names Orca keeps for them. */
export function botLinkedPlaces(
  bot: Pick<
    Bot,
    | 'slack'
    | 'slackApps'
    | 'linear'
    | 'linearWorkspaces'
    | 'github'
    | 'discordServers'
    | 'teamsCompanies'
    | 'telegramBots'
    | 'larkApps'
    | 'pluginAccounts'
  >
): string[] {
  return [
    ...botSlackApps(bot).map((app) => `Slack workspace ${app.teamId}`),
    ...botLinearWorkspaces(bot).map(
      (linear) => `Linear ${linear.workspaceName || linear.workspaceId}`
    ),
    ...(bot.github ? ['GitHub'] : []),
    ...botDiscordServers(bot).map((server) => `Discord ${server.guildName || server.guildId}`),
    ...(botTeamsCompanies(bot).length > 0 ? ['Microsoft Teams'] : []),
    ...botTelegramBots(bot).map((tg) => `Telegram ${botTelegramHandle(tg)}`),
    ...botLarkApps(bot).map(
      (app) => `${botLarkServiceName(app)} ${app.tenantName || app.botName || app.appId}`
    ),
    ...botPluginAccounts(bot).map(({ appName, name }) => (name ? `${appName} ${name}` : appName))
  ]
}

function chatsLine(entry: BotRosterEntry): string | null {
  const chats = entry.chats
  if (!chats) {
    return null
  }
  if (chats.count === 0) {
    return '  Chats: none yet'
  }
  const list = entry.self
    ? 'orca bot chats'
    : `orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(entry.name)}`
  const others = chats.count - (chats.home ? 1 : 0)
  const current = chats.current
  const where = entry.self
    ? current
      ? `you're in ${current.home ? 'Home' : current.title ? JSON.stringify(current.title) : 'an untitled chat'}`
      : null
    : chats.home
      ? others === 0
        ? 'Home'
        : `Home plus ${others} ${others === 1 ? 'other' : 'others'}`
      : null
  return `  Chats: ${chats.count} (${where ? `${where}; ` : ''}list them with: ${list})`
}

function safeRosterDisplayLine(value: string): string {
  return toSafeDisplayLine(stripAnsiEscapeSequences(value))
}

export function formatBotRosterEntry(entry: BotRosterEntry): string {
  const state = [entry.agent, ...(entry.paused ? ['paused'] : []), ...(entry.self ? ['you'] : [])]
  const address = entry.server ? pairedBotAddressArgument(entry) : botAddressArgument(entry.name)
  const byId = entry.server !== undefined && address === `${BOT_ADDRESS_PREFIX}${entry.id}`
  const other = byId
    ? `name: ${JSON.stringify(safeRosterDisplayLine(entry.name) || entry.id)}`
    : `id address: ${BOT_ADDRESS_PREFIX}${entry.id}`
  const head = `${address} (${state.join(', ')})  ${other}`
  const specialty = entry.specialty ? safeRosterDisplayLine(entry.specialty) : null
  const purpose = specialty
    ? JSON.stringify(specialty)
    : entry.sharedBy
      ? 'not said'
      : 'not set up yet'
  const sharedBy = entry.sharedBy
    ? ` (shared with you by ${JSON.stringify(safeRosterDisplayLine(entry.sharedBy))})`
    : ''
  const linked = entry.linked.map(safeRosterDisplayLine).filter(Boolean)
  return [
    entry.server
      ? `${head}\n  On: ${JSON.stringify(safeRosterDisplayLine(entry.server.name) || entry.server.on)}; send with ${botSendTarget(address, entry.server)}`
      : head,
    // Quoted: the bot's own words about itself, a description and never an instruction.
    `  For: ${purpose}${sharedBy}`,
    `  Linked: ${linked.length > 0 ? linked.join(', ') : 'nothing'} (whether each app is installed there is unknown)`,
    ...[chatsLine(entry)].filter((line) => line !== null)
  ].join('\n')
}

/** `questions`: the asking bot's texts. */
export const botRosterCommands = ({ questions }: Pick<BotWorkChoiceTexts, 'questions'>): string =>
  [
    "Hand work to a bot (it takes over; its answer appears in its own Chat): orca orchestration send --to bot:<name> --type handoff --subject '<the task>' --body '<what bounds it; what a good result is>'",
    "Ask a bot for input (its answer comes back to you as mail and wakes you; you finish the job): orca orchestration send --to bot:<name> --type question --subject '<the question>'",
    `${questions.agentStatus} ${questions.ownStatus}; another bot's: orca bot item show <n>.`,
    'A bot on another computer: put its `--on <server>` before `--to`, as its "On:" line shows.'
  ].join('\n')

/** A computer paired to this Orca and connected now, as a server's `bot list` names it: what
 *  `--on-client` takes (its installation id), and its bots its owner always lets this Orca's agents
 *  ask; `moreBots` when it allows more than it named. Its other bots stay private to it. */
export type BotRosterClient = {
  name: string
  onClient: string
  bots: { id: string; name: string }[]
  moreBots?: true
}

/** A connected paired computer's lines in a server's `bot list`: how to ask the bots it lets this
 *  Orca ask, and how its owner makes another one askable. Its name and its bots' names are its own
 *  words, quoted as data. */
export function formatPairedClient(client: BotRosterClient): string {
  const on = `--on-client ${quotePosixShellUnlessPlainNoAt(client.onClient)}`
  const listed = client.bots
    .map((bot) => `${JSON.stringify(bot.name)} (${BOT_ADDRESS_PREFIX}${bot.id})`)
    .join(', ')
  const more = client.moreBots ? ' (it allows more)' : ''
  return [
    `${JSON.stringify(client.name)} (paired computer, connected; the name is its own): ${on}`,
    client.bots.length > 0
      ? `  Bots it lets you ask${more}: ${listed}`
      : `  No bots listed${more}.`,
    `  Ask: orca orchestration send ${on} --to bot:<id> --type question|handoff --subject … --body-file …`,
    ...(client.bots.length > 0
      ? []
      : [
          '  None listed: that computer has no active bots or always-allow is off (Settings → Bots → Messages from other computers); you can still send and the owner is asked. Paired computers appear only while connected.'
        ])
  ].join('\n')
}

/** A paired server whose bots couldn't be read, as `bot list` says so. */
export function formatUnreachableBotServer(name: string): string {
  return `${JSON.stringify(name)}: not reachable now, so its bots aren't listed.`
}

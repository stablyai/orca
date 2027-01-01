// A bot's fallback agents: where its chat moves when the current agent hits a usage limit.
import { BOT_AGENTS, isBuiltInBotAgent, type BotAgent } from './core/bot-agents'
import {
  FALLBACK_AGENTS_MAX,
  type SharedFallbackAgentsSettings
} from './fallback/shared-fallback-agents'
import {
  fallbackAgentsOfEntries,
  fallbackEntryKey,
  fallbackOrderIndex,
  isCurrentFallbackEntry,
  needsFallbackEntries,
  normalizeFallbackEntryList,
  readFallbackEntries,
  readSharedFallbackEntries,
  type FallbackAgentEntry
} from './fallback/fallback-agent-entries'
import { parseFallbackEntryList } from './fallback/fallback-agent-entry-spec'

type BotAgentId = (typeof BOT_AGENTS)[number]
export type BotFallbackEntry = FallbackAgentEntry<BotAgentId>

export const BOT_FALLBACK_AGENTS_MAX = FALLBACK_AGENTS_MAX

/** `shared` follows the host's shared list, `own` the bot's own list, `off` never moves. */
export const BOT_FALLBACK_MODES = ['shared', 'own', 'off'] as const
export type BotFallbackMode = (typeof BOT_FALLBACK_MODES)[number]

export type BotFallbackFields = {
  agent: BotAgent
  launch?: { model?: string } | undefined
  fallbackMode?: BotFallbackMode | undefined
  fallbackAgents?: readonly BotAgentId[] | undefined
  fallbackEntries?: readonly BotFallbackEntry[] | undefined
}

/** The bot's own list, with models where it saved them. */
export function botOwnFallbackEntries(
  bot: Pick<BotFallbackFields, 'fallbackAgents' | 'fallbackEntries'>
): BotFallbackEntry[] {
  return readFallbackEntries(bot.fallbackAgents, bot.fallbackEntries, BOT_AGENTS)
}

const primaryOf = (bot: Pick<BotFallbackFields, 'agent' | 'launch'>) => ({
  agent: bot.agent,
  ...(bot.launch?.model ? { model: bot.launch.model } : {})
})

/** `list` without the primary agent on its model: that is already the first one the bot runs on. */
export function normalizeBotFallbackEntries(
  bot: Pick<BotFallbackFields, 'agent' | 'launch'>,
  list: unknown
): BotFallbackEntry[] {
  return normalizeFallbackEntryList(list, BOT_AGENTS).filter(
    (entry) => !isCurrentFallbackEntry(entry, primaryOf(bot))
  )
}

/** A bot saved with a list but no mode (before modes) keeps its own list; any other is shared. */
export function botFallbackMode(
  bot: Pick<BotFallbackFields, 'fallbackMode' | 'fallbackAgents'>
): BotFallbackMode {
  return bot.fallbackMode ?? (bot.fallbackAgents?.length ? 'own' : 'shared')
}

/** Where a bot's chat may move, in order: its mode's list without the primary agent. */
export function effectiveBotFallbackEntries(
  bot: BotFallbackFields,
  settings: SharedFallbackAgentsSettings | null | undefined
): BotFallbackEntry[] {
  const mode = botFallbackMode(bot)
  const list =
    mode === 'own'
      ? botOwnFallbackEntries(bot)
      : mode === 'shared'
        ? readSharedFallbackEntries(settings, BOT_AGENTS)
        : []
  return normalizeBotFallbackEntries(bot, list)
}

/** The entries after `current` in the order primary, then fallbacks, without any that would leave
 *  it where it is. Nothing for an agent outside that order, so a chat the person moved elsewhere by
 *  hand never moves again on its own. */
export function remainingBotFallbackEntries(
  bot: BotFallbackFields,
  current: { agent: string; model?: string | undefined; effort?: string | undefined },
  settings?: SharedFallbackAgentsSettings | null,
  /** Where the chat is known to sit; without it, or once the owner removed that entry, it sits where
   *  its agent and model do. */
  place?: 'primary' | BotFallbackEntry
): BotFallbackEntry[] {
  const order = [primaryOf(bot), ...effectiveBotFallbackEntries(bot, settings)]
  const saved =
    place === 'primary'
      ? 0
      : place
        ? order.findIndex((entry) => fallbackEntryKey(entry) === fallbackEntryKey(place))
        : -1
  const at = saved !== -1 ? saved : fallbackOrderIndex(order, current)
  return at === -1
    ? []
    : order
        .slice(at + 1)
        .filter(
          (entry): entry is BotFallbackEntry =>
            isBuiltInBotAgent(entry.agent) && !isCurrentFallbackEntry(entry, current)
        )
}

/** The fallback fields a bot saves for `mode`: only `own` keeps a list, so an older host that
 *  reads only `fallbackAgents` runs the own list and treats shared and off as no fallback. Models
 *  go in `fallbackEntries` beside the agent names, which older hosts drop. */
export function botFallbackFields(
  mode: BotFallbackMode | undefined,
  list: unknown
): {
  fallbackMode?: BotFallbackMode
  fallbackAgents?: BotAgentId[]
  fallbackEntries?: BotFallbackEntry[]
} {
  if (mode === 'shared' || mode === 'off') {
    return { fallbackMode: mode }
  }
  const entries = normalizeFallbackEntryList(list, BOT_AGENTS)
  return {
    ...(mode ? { fallbackMode: mode } : {}),
    ...(entries.length > 0 ? { fallbackAgents: fallbackAgentsOfEntries(entries) } : {}),
    ...(needsFallbackEntries(entries) ? { fallbackEntries: entries } : {})
  }
}

export type ParsedBotFallback =
  | { mode: 'shared' | 'off' }
  | { mode: 'own'; entries: BotFallbackEntry[] }
  | { error: string; unknown?: string }

/** `--fallback`: `shared`, `none` (or `off`, or empty), or an ordered list of agent[:model[@effort]]
 *  entries. `unknown` names the first word that is no agent a bot runs on. */
export function parseBotFallbackAgents(raw: string): ParsedBotFallback {
  const words = raw
    .split(/[\s,]+/)
    .map((word) => word.trim().toLowerCase())
    .filter((word) => word.length > 0)
  if (words.length === 0 || (words.length === 1 && (words[0] === 'none' || words[0] === 'off'))) {
    return { mode: 'off' }
  }
  if (words.length === 1 && words[0] === 'shared') {
    return { mode: 'shared' }
  }
  const parsed = parseFallbackEntryList(raw, BOT_AGENTS)
  if ('error' in parsed) {
    return parsed.unknownAgent !== undefined
      ? { error: parsed.error, unknown: parsed.unknownAgent }
      : { error: parsed.error }
  }
  return { mode: 'own', entries: parsed.entries }
}

/** What the CLI and Settings say when the bot's host refuses the fallback fields (an older build). */
export const BOT_FALLBACK_HOST_TOO_OLD =
  'The host running this bot is on an older Orca build that does not support fallback agents, or a model on a fallback agent, yet. Update Orca on that host and try again.'

/** An older host's strict bots.update refusing a fallback field it does not know. */
export function isUnsupportedBotFallbackMessage(message: string): boolean {
  return /unrecognized key.*fallback(Agents|Mode|Entries)/i.test(message)
}

// A bot's fallback agents: where its chat moves when the current agent hits a usage limit.
import { BOT_AGENTS } from './bot-agents'
import {
  FALLBACK_AGENTS_MAX,
  normalizeFallbackAgentList,
  readSharedFallbackAgents,
  type SharedFallbackAgentsSettings
} from '../settings/shared-fallback-agents'

type BotAgentId = (typeof BOT_AGENTS)[number]

export const BOT_FALLBACK_AGENTS_MAX = FALLBACK_AGENTS_MAX

/** `shared` follows the host's shared list, `own` the bot's own list, `off` never moves. */
export const BOT_FALLBACK_MODES = ['shared', 'own', 'off'] as const
export type BotFallbackMode = (typeof BOT_FALLBACK_MODES)[number]

export type BotFallbackFields = {
  agent: BotAgentId
  fallbackMode?: BotFallbackMode | undefined
  fallbackAgents?: readonly BotAgentId[] | undefined
}

/** `list` without the primary agent: it is already the first one the bot runs on. */
export function normalizeBotFallbackAgents(
  primary: BotAgentId,
  list: readonly string[] | undefined
): BotAgentId[] {
  return normalizeFallbackAgentList(list, BOT_AGENTS).filter((agent) => agent !== primary)
}

/** A bot saved with a list but no mode (before modes) keeps its own list; any other is shared. */
export function botFallbackMode(
  bot: Pick<BotFallbackFields, 'fallbackMode' | 'fallbackAgents'>
): BotFallbackMode {
  return bot.fallbackMode ?? (bot.fallbackAgents?.length ? 'own' : 'shared')
}

/** The agents a bot's chat may move to, in order: its mode's list without the primary agent. */
export function effectiveBotFallbackAgents(
  bot: BotFallbackFields,
  settings: SharedFallbackAgentsSettings | null | undefined
): BotAgentId[] {
  const mode = botFallbackMode(bot)
  const list =
    mode === 'own'
      ? bot.fallbackAgents
      : mode === 'shared'
        ? readSharedFallbackAgents(settings, BOT_AGENTS)
        : []
  return normalizeBotFallbackAgents(bot.agent, list)
}

/** The agents after `current` in the order primary, then fallbacks. Nothing for an agent outside
 *  that order, so a chat the person moved elsewhere by hand never moves again on its own. */
export function remainingBotFallbackAgents(
  bot: BotFallbackFields,
  current: string,
  settings?: SharedFallbackAgentsSettings | null
): BotAgentId[] {
  const order = [bot.agent, ...effectiveBotFallbackAgents(bot, settings)]
  const at = order.map(String).indexOf(current)
  return at === -1 ? [] : order.slice(at + 1)
}

/** The fallback fields a bot saves for `mode`: only `own` keeps a list, so an older host that
 *  reads only `fallbackAgents` runs the own list and treats shared and off as no fallback. */
export function botFallbackFields(
  mode: BotFallbackMode | undefined,
  list: readonly string[] | undefined
): { fallbackMode?: BotFallbackMode; fallbackAgents?: BotAgentId[] } {
  if (mode === 'shared' || mode === 'off') {
    return { fallbackMode: mode }
  }
  const agents = normalizeFallbackAgentList(list, BOT_AGENTS)
  return {
    ...(mode ? { fallbackMode: mode } : {}),
    ...(agents.length > 0 ? { fallbackAgents: agents } : {})
  }
}

function isBotAgentId(agent: string): agent is BotAgentId {
  return BOT_AGENTS.some((entry) => entry === agent)
}

export type ParsedBotFallback =
  | { mode: 'shared' | 'off' }
  | { mode: 'own'; agents: BotAgentId[] }
  | { unknown: string }

/** `--fallback`: `shared`, `none` (or `off`, or empty), or an ordered `codex,gemini` list. `unknown`
 *  names the first word that is no agent a bot runs on. */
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
  const agents: BotAgentId[] = []
  for (const word of words) {
    if (!isBotAgentId(word)) {
      return { unknown: word }
    }
    agents.push(word)
  }
  return { mode: 'own', agents }
}

/** What the CLI and Settings say when the bot's host refuses the fallback fields (an older build). */
export const BOT_FALLBACK_HOST_TOO_OLD =
  'The host running this bot is on an older Orca build that does not support fallback agents yet. Update Orca on that host and try again.'

/** An older host's strict bots.update refusing a fallback field it does not know. */
export function isUnsupportedBotFallbackMessage(message: string): boolean {
  return /unrecognized key.*fallback(Agents|Mode)/i.test(message)
}

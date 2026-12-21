// A bot's ordered fallback agents: where its chat moves when the current agent hits a usage limit.
import { BOT_AGENTS } from './bot-agents'

type BotAgentId = (typeof BOT_AGENTS)[number]

/** Matches the usage-limit continue's five-hop cap; a move whose reset is unknown is not on that
 *  chain, so the list itself bounds the hops. */
export const BOT_FALLBACK_AGENTS_MAX = 5

/** The list as saved: the primary agent and repeats dropped, first mention kept. */
export function normalizeBotFallbackAgents(
  primary: BotAgentId,
  list: readonly BotAgentId[] | undefined
): BotAgentId[] {
  const seen = new Set<string>([primary])
  const kept: BotAgentId[] = []
  for (const agent of list ?? []) {
    if (kept.length >= BOT_FALLBACK_AGENTS_MAX) {
      break
    }
    if (!seen.has(agent)) {
      seen.add(agent)
      kept.push(agent)
    }
  }
  return kept
}

/** The agents after `current` in the order primary, then fallbacks. Nothing for an agent outside
 *  that order, so a chat the person moved elsewhere by hand never moves again on its own. */
export function remainingBotFallbackAgents(
  bot: { agent: BotAgentId; fallbackAgents?: readonly BotAgentId[] | undefined },
  current: string
): BotAgentId[] {
  const order = [bot.agent, ...normalizeBotFallbackAgents(bot.agent, bot.fallbackAgents)]
  const at = order.map(String).indexOf(current)
  return at === -1 ? [] : order.slice(at + 1)
}

function isBotAgentId(agent: string): agent is BotAgentId {
  return BOT_AGENTS.some((entry) => entry === agent)
}

/** `--fallback codex,gemini` as a list; `none` (or empty) clears it. `unknown` names the first
 *  word that is no agent a bot runs on. */
export function parseBotFallbackAgents(
  raw: string
): { agents: BotAgentId[] } | { unknown: string } {
  const words = raw
    .split(/[\s,]+/)
    .map((word) => word.trim().toLowerCase())
    .filter((word) => word.length > 0)
  if (words.length === 0 || (words.length === 1 && (words[0] === 'none' || words[0] === 'off'))) {
    return { agents: [] }
  }
  const agents: BotAgentId[] = []
  for (const word of words) {
    if (!isBotAgentId(word)) {
      return { unknown: word }
    }
    agents.push(word)
  }
  return { agents }
}

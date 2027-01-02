// The shared, ordered fallback-agent lists: where a bot chat or a worker moves when its agent hits a usage limit.
import { BOT_AGENTS } from '../core/bot-agents'

/** Agents the list may name: the ones a chat can switch to in place. */
export const FALLBACK_AGENT_CHOICES = BOT_AGENTS
export type FallbackAgentId = (typeof FALLBACK_AGENT_CHOICES)[number]

/** Matches the usage-limit continue's five-hop cap; a move whose reset is unknown is not on that
 *  chain, so the list itself bounds the hops. */
export const FALLBACK_AGENTS_MAX = 5

export type SharedFallbackAgentsSettings = {
  sharedFallbackAgents?: readonly string[]
  /** The same list with each entry's model and effort; see readSharedFallbackEntries. */
  sharedFallbackEntries?: readonly unknown[]
  /** Workers' own list; null or absent until saved, when it reads as the chat list. */
  sharedWorkerFallbackAgents?: readonly string[] | null
  sharedWorkerFallbackEntries?: readonly unknown[]
}

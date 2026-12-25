// The shared, ordered fallback-agent list: where a chat moves when its agent hits a usage limit.
import * as z from 'zod'
import { BOT_AGENTS } from '../bots/core/bot-agents'

/** Agents the list may name: the ones a chat can switch to in place. */
export const FALLBACK_AGENT_CHOICES = BOT_AGENTS
export type FallbackAgentId = (typeof FALLBACK_AGENT_CHOICES)[number]

/** Matches the usage-limit continue's five-hop cap; a move whose reset is unknown is not on that
 *  chain, so the list itself bounds the hops. */
export const FALLBACK_AGENTS_MAX = 5

/** `list` as saved: known agents only, first mention kept, at most five. Unknown ids (a newer host's
 *  agent) are dropped rather than refused, so mixed versions still read the rest. */
export function normalizeFallbackAgentList(list: unknown): FallbackAgentId[]
export function normalizeFallbackAgentList<T extends string>(
  list: unknown,
  allowed: readonly T[]
): T[]
export function normalizeFallbackAgentList(
  list: unknown,
  allowed: readonly string[] = FALLBACK_AGENT_CHOICES
): string[] {
  const kept: string[] = []
  if (!Array.isArray(list)) {
    return kept
  }
  for (const agent of list) {
    if (kept.length >= FALLBACK_AGENTS_MAX) {
      break
    }
    const known = allowed.find((entry) => entry === agent)
    if (known !== undefined && !kept.includes(known)) {
      kept.push(known)
    }
  }
  return kept
}

export type SharedFallbackAgentsSettings = {
  sharedFallbackAgents?: readonly string[]
  /** The same list with each entry's model and effort; see readSharedFallbackEntries. */
  sharedFallbackEntries?: readonly unknown[]
}

/** The shared list a host acts on; empty (the default) means no fallback. */
export function readSharedFallbackAgents(
  settings: SharedFallbackAgentsSettings | null | undefined
): FallbackAgentId[]
export function readSharedFallbackAgents<T extends string>(
  settings: SharedFallbackAgentsSettings | null | undefined,
  allowed: readonly T[]
): T[]
export function readSharedFallbackAgents(
  settings: SharedFallbackAgentsSettings | null | undefined,
  allowed: readonly string[] = FALLBACK_AGENT_CHOICES
): string[] {
  return normalizeFallbackAgentList(settings?.sharedFallbackAgents, allowed)
}

/** The host-owned settings that hold the shared list, and their defaults (no fallback). */
export const SHARED_FALLBACK_SETTINGS = {
  shape: () => ({
    // Unknown agent ids survive so a newer host's agents are not lost; readers normalize the list.
    sharedFallbackAgents: z.array(z.string()),
    // The same list with models and efforts; the host derives sharedFallbackAgents from it.
    sharedFallbackEntries: z.array(z.unknown())
  }),
  defaults: (): { sharedFallbackAgents: string[]; sharedFallbackEntries: unknown[] } => ({
    sharedFallbackAgents: [],
    sharedFallbackEntries: []
  }),
  // They pick the agents and models every bot on the shared list moves its chats to, so only a
  // person at a paired desktop app may change them.
  keys: ['sharedFallbackAgents', 'sharedFallbackEntries'] as const
}

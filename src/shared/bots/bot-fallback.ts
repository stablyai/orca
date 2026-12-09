import {
  BOT_AGENTS,
  BOT_FALLBACK_AGENTS_MAX,
  isBotAgent,
  type BotAgent,
  type BotFallbackEntry
} from '../bot-types'

/** Converts legacy string entries and object entries into canonical `{ agent, model? }` form. */
export function normalizeBotFallbackEntry(
  entry: string | { agent: string; model?: string }
): BotFallbackEntry | null {
  if (typeof entry === 'string') {
    return isBotAgent(entry) ? { agent: entry } : null
  }
  if (!isBotAgent(entry.agent)) {
    return null
  }
  const model = entry.model?.trim()
  return model ? { agent: entry.agent, model } : { agent: entry.agent }
}

/** Normalizes, deduplicates by agent, strips `primaryAgent`, and caps the fallback list. */
export function normalizeBotFallbackAgents(
  entries: readonly (string | { agent: string; model?: string })[] | null | undefined,
  primaryAgent?: string
): BotFallbackEntry[] {
  if (!entries?.length) {
    return []
  }
  const seen = new Set<BotAgent>()
  const normalized: BotFallbackEntry[] = []
  for (const raw of entries) {
    const entry = normalizeBotFallbackEntry(raw)
    if (!entry || entry.agent === primaryAgent || seen.has(entry.agent)) {
      continue
    }
    seen.add(entry.agent)
    normalized.push(entry)
    if (normalized.length >= BOT_FALLBACK_AGENTS_MAX) {
      break
    }
  }
  return normalized
}

/** Parses `<agent>` or `<agent>:<model>` from CLI flags into a validated fallback entry. */
export function parseBotFallbackSpec(raw: string): BotFallbackEntry {
  const trimmed = raw.trim()
  const colonIndex = trimmed.indexOf(':')
  const agent = colonIndex === -1 ? trimmed : trimmed.slice(0, colonIndex).trim()
  const model = colonIndex === -1 ? undefined : trimmed.slice(colonIndex + 1).trim()
  if (!isBotAgent(agent)) {
    throw new Error(`Invalid fallback agent "${agent}". Valid agents: ${BOT_AGENTS.join(', ')}`)
  }
  if (colonIndex !== -1 && !model) {
    throw new Error(`Missing model after ":" in fallback entry "${raw}".`)
  }
  return model ? { agent, model } : { agent }
}

/** Formats a fallback entry for CLI/text output (`agent (model)` or `agent`). */
export function formatBotFallbackEntry(entry: string | { agent: string; model?: string }): string {
  const normalized = normalizeBotFallbackEntry(entry)
  if (!normalized) {
    return String(entry)
  }
  return normalized.model ? `${normalized.agent} (${normalized.model})` : normalized.agent
}

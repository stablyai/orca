import {
  BOT_AGENTS,
  BOT_FALLBACK_AGENTS_MAX,
  isBotAgent,
  type BotAgent,
  type BotFallbackEntry
} from '../bot-types'

/** Converts legacy string entries and object entries into canonical `{ agent, model?, effort? }` form. */
export function normalizeBotFallbackEntry(
  entry: string | { agent: string; model?: string; effort?: string }
): BotFallbackEntry | null {
  if (typeof entry === 'string') {
    return isBotAgent(entry) ? { agent: entry } : null
  }
  if (!isBotAgent(entry.agent)) {
    return null
  }
  const model = entry.model?.trim()
  const effort = entry.effort?.trim()
  return {
    agent: entry.agent,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {})
  }
}

/** Normalizes, deduplicates by agent, strips `primaryAgent`, and caps the fallback list. */
export function normalizeBotFallbackAgents(
  entries:
    | readonly (string | { agent: string; model?: string; effort?: string })[]
    | null
    | undefined,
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

/** Parses `<agent>`, `<agent>@<effort>`, `<agent>:<model>`, or `<agent>:<model>@<effort>` from CLI flags. */
export function parseBotFallbackSpec(raw: string): BotFallbackEntry {
  const trimmed = raw.trim()
  const colonIndex = trimmed.indexOf(':')
  let agent: string
  let model: string | undefined
  let effort: string | undefined
  if (colonIndex === -1) {
    const atIndex = trimmed.lastIndexOf('@')
    if (atIndex === -1) {
      agent = trimmed
    } else {
      agent = trimmed.slice(0, atIndex).trim()
      effort = trimmed.slice(atIndex + 1).trim()
      if (!effort) {
        throw new Error(`Missing effort after "@" in fallback entry "${raw}".`)
      }
    }
  } else {
    agent = trimmed.slice(0, colonIndex).trim()
    const afterColon = trimmed.slice(colonIndex + 1).trim()
    const atIndex = afterColon.lastIndexOf('@')
    if (atIndex === -1) {
      model = afterColon
    } else {
      model = afterColon.slice(0, atIndex).trim()
      effort = afterColon.slice(atIndex + 1).trim()
      if (!effort) {
        throw new Error(`Missing effort after "@" in fallback entry "${raw}".`)
      }
    }
    if (!model) {
      throw new Error(`Missing model after ":" in fallback entry "${raw}".`)
    }
  }
  if (!isBotAgent(agent)) {
    throw new Error(`Invalid fallback agent "${agent}". Valid agents: ${BOT_AGENTS.join(', ')}`)
  }
  return {
    agent,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {})
  }
}

/** Formats a fallback entry for CLI/text output. */
export function formatBotFallbackEntry(
  entry: string | { agent: string; model?: string; effort?: string }
): string {
  const normalized = normalizeBotFallbackEntry(entry)
  if (!normalized) {
    return String(entry)
  }
  if (normalized.model && normalized.effort) {
    return `${normalized.agent} (${normalized.model}@${normalized.effort})`
  }
  if (normalized.model) {
    return `${normalized.agent} (${normalized.model})`
  }
  if (normalized.effort) {
    return `${normalized.agent} (@${normalized.effort})`
  }
  return normalized.agent
}

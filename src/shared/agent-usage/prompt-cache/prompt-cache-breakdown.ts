import {
  mergePromptCacheSummaries,
  parsePromptCacheSummary,
  type PromptCacheSummary
} from './prompt-cache-stats'

export const PROMPT_CACHE_SOURCES = ['automations', 'workers', 'bots'] as const
export type PromptCacheSource = (typeof PROMPT_CACHE_SOURCES)[number]

/** Bot chat turns of an agent Orca reads no cache numbers for; their rows say unknown. */
export const PROMPT_CACHE_OTHER_AGENT = 'other'

export type PromptCacheBreakdownRow = {
  source: PromptCacheSource
  agent: string
  summary: PromptCacheSummary
}

export const PROMPT_CACHE_ITEM_KINDS = ['automation', 'bot', 'workers'] as const

/** One automation, one bot (its automations and chat turns) or one agent's workers. */
export type PromptCacheItem = {
  kind: (typeof PROMPT_CACHE_ITEM_KINDS)[number]
  /** Unique within a host: an automation id, a bot id or an agent. */
  key: string
  /** The automation's or bot's name, or the workers' agent. */
  label: string
  summary: PromptCacheSummary
}

/** One host's hit rates per source and agent, and per automation, bot and worker agent. */
export type PromptCacheBreakdown = {
  rows: PromptCacheBreakdownRow[]
  items: PromptCacheItem[]
  /** Usage is still being recorded; ask again shortly. */
  pending: boolean
}

/** Merges summaries that share a source and agent, so each pair is one row. */
export function promptCacheBreakdownRows(
  entries: Iterable<PromptCacheBreakdownRow>
): PromptCacheBreakdownRow[] {
  const grouped = new Map<string, PromptCacheBreakdownRow>()
  for (const entry of entries) {
    const key = `${entry.source}\u0000${entry.agent}`
    const known = grouped.get(key)
    grouped.set(
      key,
      known
        ? { ...known, summary: mergePromptCacheSummaries([known.summary, entry.summary]) }
        : entry
    )
  }
  return [...grouped.values()]
}

/** Merges items that name one automation, bot or agent, such as a bot's automations and its chats. */
export function mergePromptCacheItems(items: Iterable<PromptCacheItem>): PromptCacheItem[] {
  const merged = new Map<string, PromptCacheItem>()
  for (const item of items) {
    const key = `${item.kind}\u0000${item.key}`
    const known = merged.get(key)
    merged.set(
      key,
      known ? { ...known, summary: mergePromptCacheSummaries([known.summary, item.summary]) } : item
    )
  }
  return [...merged.values()]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** Reads a host's breakdown; rows that fail to parse are dropped. */
export function parsePromptCacheBreakdown(value: unknown): PromptCacheBreakdown {
  const rows = isRecord(value) && Array.isArray(value.rows) ? value.rows : []
  const items = isRecord(value) && Array.isArray(value.items) ? value.items : []
  return {
    pending: isRecord(value) && value.pending === true,
    items: items.flatMap((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.key !== 'string' || typeof entry.label !== 'string') {
        return []
      }
      const kind = PROMPT_CACHE_ITEM_KINDS.find((known) => known === entry.kind)
      const summary = parsePromptCacheSummary(entry.summary)
      return kind && summary ? [{ kind, key: entry.key, label: entry.label, summary }] : []
    }),
    rows: rows.flatMap((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.agent !== 'string') {
        return []
      }
      const source = PROMPT_CACHE_SOURCES.find((known) => known === entry.source)
      const summary = parsePromptCacheSummary(entry.summary)
      return source && summary ? [{ source, agent: entry.agent, summary }] : []
    })
  }
}

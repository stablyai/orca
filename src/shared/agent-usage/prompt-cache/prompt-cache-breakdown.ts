import {
  mergePromptCacheSummaries,
  parsePromptCacheSummary,
  type PromptCacheSummary
} from './prompt-cache-stats'

export const PROMPT_CACHE_SOURCES = ['automations', 'workers', 'bots'] as const
export type PromptCacheSource = (typeof PROMPT_CACHE_SOURCES)[number]

export type PromptCacheBreakdownRow = {
  source: PromptCacheSource
  agent: string
  summary: PromptCacheSummary
}

/** One host's hit rates per source and agent, for Stats & Usage. */
export type PromptCacheBreakdown = {
  rows: PromptCacheBreakdownRow[]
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** Reads a host's breakdown; rows that fail to parse are dropped. */
export function parsePromptCacheBreakdown(value: unknown): PromptCacheBreakdown {
  const rows = isRecord(value) && Array.isArray(value.rows) ? value.rows : []
  return {
    pending: isRecord(value) && value.pending === true,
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

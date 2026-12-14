import type { AgentSessionCompactionTokens } from '../agent-session/conversation-context/agent-session-compaction'
import type { StructuredAgentContextUsage } from '../agent-session/conversation-context/structured-agent-session-context-usage'

/** Reduce provider context breakdowns to the rows shown by the composer ring. */
export type NativeChatContextUsageSummary = {
  /** Null, with the window, when the provider states only a percentage. */
  usedTokens: number | null
  windowTokens: number | null
  percentage: number
  /** Where the provider compacts on its own, when known below `windowTokens`. */
  autoCompactAtTokens?: number
  estimated: boolean
  /** Largest first, as a share of the window; empty rows are dropped, and deferred rows sit outside the used total. */
  rows: readonly { name: string; tokens: number; percentage: number; deferred?: true }[]
}

/** Past this the window is nearly spent, so the ring turns red to say so. */
const CRITICAL_PERCENTAGE = 90

/** Effective warning share: the larger of full-window share and auto-compact threshold share. */
export function contextUsageWarningPercentage(usage: NativeChatContextUsageSummary): number {
  const threshold = usage.autoCompactAtTokens
  if (
    usage.usedTokens !== null &&
    usage.windowTokens !== null &&
    usage.windowTokens > 0 &&
    threshold !== undefined &&
    threshold > 0 &&
    threshold < usage.windowTokens
  ) {
    return Math.max(usage.percentage, (usage.usedTokens / threshold) * 100)
  }
  return usage.percentage
}

/** What a ring draws: its fill clamped to 0-100, the red state, token counts, and any compaction threshold. */
export function contextUsageRingReadout(usage: NativeChatContextUsageSummary): {
  filled: number
  critical: boolean
  /** Null when the provider states only a percentage. */
  tokens: { used: string; window: string } | null
  /** Null when no auto-compaction threshold below the full window is known. */
  autoCompact: { tokens: string; percentage: number } | null
} {
  const autoCompactAtTokens =
    usage.autoCompactAtTokens !== undefined &&
    usage.windowTokens !== null &&
    usage.windowTokens > 0 &&
    usage.autoCompactAtTokens > 0 &&
    usage.autoCompactAtTokens < usage.windowTokens
      ? usage.autoCompactAtTokens
      : null
  return {
    filled: Math.min(Math.max(usage.percentage, 0), 100),
    critical: contextUsageWarningPercentage(usage) >= CRITICAL_PERCENTAGE,
    tokens:
      usage.usedTokens === null || usage.windowTokens === null
        ? null
        : {
            used: formatContextTokenCount(usage.usedTokens),
            window: formatContextTokenCount(usage.windowTokens)
          },
    autoCompact:
      autoCompactAtTokens !== null && usage.windowTokens !== null
        ? {
            tokens: formatContextTokenCount(autoCompactAtTokens),
            percentage: Math.min(
              Math.max(Math.round((autoCompactAtTokens / usage.windowTokens) * 100), 1),
              99
            )
          }
        : null
  }
}

function rowPercentage(tokens: number, windowTokens: number | null): number {
  return windowTokens !== null && windowTokens > 0
    ? Math.round((tokens / windowTokens) * 1000) / 10
    : 0
}

export function summarizeContextUsage(
  usage: StructuredAgentContextUsage
): NativeChatContextUsageSummary {
  return {
    usedTokens: usage.usedTokens,
    windowTokens: usage.windowTokens,
    percentage: usage.percentage,
    ...(usage.autoCompactAtTokens !== undefined
      ? { autoCompactAtTokens: usage.autoCompactAtTokens }
      : {}),
    estimated: usage.estimated,
    rows: usage.categories
      .filter((row) => row.tokens > 0)
      .map((row) => ({
        name: row.name,
        tokens: row.tokens,
        percentage: rowPercentage(row.tokens, usage.windowTokens),
        ...(row.deferred === true ? { deferred: true as const } : {})
      }))
      .sort((left, right) => right.tokens - left.tokens)
  }
}

/** The CLI can repeat a category name, so a row's key counts which repeat it is. */
export function keyContextUsageRows(
  rows: NativeChatContextUsageSummary['rows']
): { key: string; row: NativeChatContextUsageSummary['rows'][number] }[] {
  const seen = new Map<string, number>()
  return rows.map((row) => {
    const repeat = seen.get(row.name) ?? 0
    seen.set(row.name, repeat + 1)
    return { key: `${repeat}:${row.name}`, row }
  })
}

/** `18.6k`, `981.4k`, `1M`: capital M, since a lowercase one reads as minutes. */
export function formatContextTokenCount(tokens: number): string {
  const safe = Math.max(0, tokens)
  // Compared after rounding, so 999,960 reads `1M` rather than `1000k`.
  if (Math.round(safe / 100) >= 10_000) {
    return `${trimZero((safe / 1_000_000).toFixed(1))}M`
  }
  if (safe >= 1_000) {
    return `${trimZero((safe / 1_000).toFixed(1))}k`
  }
  return String(Math.round(safe))
}

function trimZero(value: string): string {
  return value.endsWith('.0') ? value.slice(0, -2) : value
}

/** Which sizes line a compaction row shows, with its formatted values; null when none was reported. */
export function nativeChatCompactionSizes({
  tokensBefore,
  tokensAfter
}: AgentSessionCompactionTokens): {
  copy: 'tokens' | 'tokensBefore' | 'tokensAfter'
  values: { before?: string; after?: string }
} | null {
  const before = tokensBefore ? formatContextTokenCount(tokensBefore) : undefined
  const after = tokensAfter ? formatContextTokenCount(tokensAfter) : undefined
  const copy = before ? (after ? 'tokens' : 'tokensBefore') : after ? 'tokensAfter' : null
  return copy ? { copy, values: { before, after } } : null
}

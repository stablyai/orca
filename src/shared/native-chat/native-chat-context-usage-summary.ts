import type { AgentSessionCompactionTokens } from '../agent-session/conversation-context/agent-session-compaction'
import type { StructuredAgentContextUsage } from '../agent-session/conversation-context/structured-agent-session-context-usage'

/** Reduce provider context breakdowns to the rows shown by the composer ring. */
export type NativeChatContextUsageSummary = {
  reportedModel?: string
  /** Null, with the window, when the provider states only a percentage. */
  usedTokens: number | null
  windowTokens: number | null
  percentage: number
  estimated: boolean
  /** Largest first, as a share of the window; empty rows are dropped, and deferred rows sit outside the used total. */
  rows: readonly {
    id?: string
    name: string
    tokens: number
    percentage: number
    deferred?: true
  }[]
}

/** Past this the window is nearly spent, so the ring turns red to say so. */
const CRITICAL_PERCENTAGE = 90

/** What a ring draws: its fill clamped to 0-100, the red state, and the token counts as shown. */
export function contextUsageRingReadout(usage: NativeChatContextUsageSummary): {
  filled: number
  critical: boolean
  /** Null when the provider states only a percentage. */
  tokens: { used: string; window: string } | null
} {
  return {
    filled: Math.min(Math.max(usage.percentage, 0), 100),
    critical: usage.percentage >= CRITICAL_PERCENTAGE,
    tokens:
      usage.usedTokens === null || usage.windowTokens === null
        ? null
        : {
            used: formatContextTokenCount(usage.usedTokens),
            window: formatContextTokenCount(usage.windowTokens)
          }
  }
}

function rowPercentage(tokens: number, windowTokens: number | null): number {
  return windowTokens !== null && windowTokens > 0
    ? Math.round((tokens / windowTokens) * 1000) / 10
    : 0
}

/** The names providers print, for rows that arrive without an id. Any other name stays as sent. */
const CATEGORY_IDS_BY_NAME = new Map([
  ['System prompt', 'system_prompt'],
  ['System tools', 'system_tools'],
  ['System tools (deferred)', 'system_tools_deferred'],
  ['MCP tools', 'mcp_tools'],
  ['MCP tools (deferred)', 'mcp_tools_deferred'],
  ['MCP instructions', 'mcp_instructions'],
  ['Custom agents', 'custom_agents'],
  ['Memory files', 'memory_files'],
  ['Skills', 'skills'],
  ['Messages', 'messages'],
  ['Autocompact buffer', 'autocompact_buffer'],
  ['Compact buffer', 'compact_buffer'],
  ['Free space', 'free_space']
])

/** What a row's tokens are: filling the window, held back for compaction, still free, or outside it. */
export function contextUsageRowGroup(
  row: NativeChatContextUsageSummary['rows'][number]
): 'used' | 'reserved' | 'free' | 'deferred' {
  if (row.deferred) {
    return 'deferred'
  }
  if (row.id === 'free_space') {
    return 'free'
  }
  return row.id === 'autocompact_buffer' || row.id === 'compact_buffer' ? 'reserved' : 'used'
}

export function summarizeContextUsage(
  usage: StructuredAgentContextUsage
): NativeChatContextUsageSummary {
  return {
    reportedModel: usage.reportedModel,
    usedTokens: usage.usedTokens,
    windowTokens: usage.windowTokens,
    percentage: usage.percentage,
    estimated: usage.estimated,
    rows: usage.categories
      .filter((row) => row.tokens > 0)
      .map((row) => {
        const id = row.id || CATEGORY_IDS_BY_NAME.get(row.name)
        return {
          ...(id ? { id } : {}),
          name: row.name,
          tokens: row.tokens,
          percentage: rowPercentage(row.tokens, usage.windowTokens),
          ...(row.deferred === true ? { deferred: true as const } : {})
        }
      })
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
  const thousandTenths = Math.round(safe / 100)
  // Compared after rounding, so 999,960 reads `1M` rather than `1000k`.
  if (thousandTenths >= 10_000) {
    const millionTenths = Math.round(safe / 100_000)
    return `${trimZero((millionTenths / 10).toFixed(1))}M`
  }
  if (safe >= 1_000) {
    return `${trimZero((thousandTenths / 10).toFixed(1))}k`
  }
  return String(Math.round(safe))
}

function trimZero(value: string): string {
  return value.endsWith('.0') ? value.slice(0, -2) : value
}

/** Which sizes line a compaction row shows, with its formatted values; null when none was reported. */
export function nativeChatCompactionSizes({
  evidence,
  tokensBefore,
  tokensAfter
}: AgentSessionCompactionTokens): {
  copy: 'tokens' | 'tokensBefore' | 'tokensAfter'
  values: { before?: string; after?: string }
} | null {
  const before = tokensBefore ? formatContextTokenCount(tokensBefore) : undefined
  const after = tokensAfter
    ? (evidence?.measurement === 'estimated' ? '≈' : '') + formatContextTokenCount(tokensAfter)
    : undefined
  const copy = before ? (after ? 'tokens' : 'tokensBefore') : after ? 'tokensAfter' : null
  return copy ? { copy, values: { before, after } } : null
}

/** The change is relative to the previous context, not the model's window. */
export function nativeChatCompactionDetails(
  { tokensBefore, tokensAfter, evidence }: AgentSessionCompactionTokens,
  locale: string
) {
  const number = new Intl.NumberFormat(locale)
  const change =
    tokensBefore &&
    tokensAfter &&
    (evidence?.measurement === 'boundary' || evidence?.measurement === 'usage')
      ? new Intl.NumberFormat(locale, {
          style: 'percent',
          maximumFractionDigits: 1,
          signDisplay: 'exceptZero'
        }).format((tokensAfter - tokensBefore) / tokensBefore)
      : null
  return {
    before: tokensBefore ? number.format(tokensBefore) : null,
    after: tokensAfter
      ? (evidence?.measurement === 'estimated' ? '≈' : '') + number.format(tokensAfter)
      : null,
    change
  }
}

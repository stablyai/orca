import type {
  AgentSessionContextUsageCategory,
  AgentSessionContextUsageChild
} from '../agent-session/conversation-context/agent-session-context-usage'
import type { AgentSessionCompactionTokens } from '../agent-session/conversation-context/agent-session-compaction'
import type { StructuredAgentContextUsage } from '../agent-session/conversation-context/structured-agent-session-context-usage'

/** What a breakdown row counts as; each slot has one color. */
export type ContextUsageSlot =
  | 'messages'
  | 'system-prompt'
  | 'system-tools'
  | 'skills'
  | 'rules'
  | 'agents'
  | 'plugins'
  | 'other'
  | 'mcp'

export type ContextUsageRow = {
  id?: string
  name: string
  tokens: number
  /** Share of the window, to one decimal. */
  percentage: number
  /** Only `used` rows fill the window; `deferred` ones sit outside it. */
  kind: 'used' | 'buffer' | 'free' | 'deferred'
  slot: ContextUsageSlot
  children?: readonly AgentSessionContextUsageChild[]
  childrenRest?: { count: number; tokens: number }
}

/** How the newest request split its input; the percentages add up to 100. */
export type ContextUsageCacheSplit = {
  reusedTokens: number
  freshTokens: number
  reusedPercent: number
  freshPercent: number
}

/** Provider context usage as the composer's readout shows it. */
export type NativeChatContextUsageSummary = {
  /** Null, with the window, when the provider states only a percentage. */
  usedTokens: number | null
  windowTokens: number | null
  percentage: number
  estimated: boolean
  /** The rows are estimates scaled to a measured total. */
  breakdownEstimated: boolean
  /** In a fixed order, so rows keep their places while a turn runs; empty rows are dropped. */
  rows: readonly ContextUsageRow[]
  /** Null unless the newest request's split was measured. */
  cache: ContextUsageCacheSplit | null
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

function toOneDecimal(value: number): number {
  return Math.round(value * 10) / 10
}

function rowPercentage(tokens: number, windowTokens: number | null): number {
  return windowTokens !== null && windowTokens > 0 ? toOneDecimal((tokens / windowTokens) * 100) : 0
}

/** Known categories in display order. Rows sharing a place are sorted by size. */
const CATEGORY_PLACES: readonly { ids: readonly string[]; slot: ContextUsageSlot }[] = [
  { ids: ['messages'], slot: 'messages' },
  { ids: ['system_prompt'], slot: 'system-prompt' },
  { ids: ['system_tools'], slot: 'system-tools' },
  { ids: ['skills'], slot: 'skills' },
  { ids: ['user_rules', 'memory_files'], slot: 'rules' },
  { ids: ['subagents', 'custom_agents'], slot: 'agents' },
  { ids: ['plugins'], slot: 'plugins' },
  { ids: ['other'], slot: 'other' },
  { ids: ['mcp_tools'], slot: 'mcp' },
  { ids: ['mcp_instructions'], slot: 'mcp' }
]
const UNKNOWN_PLACE = CATEGORY_PLACES.findIndex(({ slot }) => slot === 'other')
const KIND_ORDER = ['used', 'buffer', 'free', 'deferred'] as const
const BUFFER_IDS = new Set(['autocompact_buffer', 'compact_buffer'])

/** Older providers send no id, but their English names spell it. */
function categoryKey({ id, name }: Pick<AgentSessionContextUsageCategory, 'id' | 'name'>): string {
  return id ?? name.trim().toLowerCase().replace(/\s+/g, '_')
}

function categoryPlace(key: string): number {
  const place = CATEGORY_PLACES.findIndex(({ ids }) => ids.includes(key))
  return place === -1 ? UNKNOWN_PLACE : place
}

function categoryKind(
  category: AgentSessionContextUsageCategory,
  key: string
): ContextUsageRow['kind'] {
  if (category.deferred) {
    return 'deferred'
  }
  return key === 'free_space' ? 'free' : BUFFER_IDS.has(key) ? 'buffer' : 'used'
}

function categoryRow(
  category: AgentSessionContextUsageCategory,
  windowTokens: number | null
): { place: number; row: ContextUsageRow } {
  const key = categoryKey(category)
  const kind = categoryKind(category, key)
  const place = kind === 'used' ? categoryPlace(key) : UNKNOWN_PLACE
  return {
    place,
    row: {
      ...(category.id ? { id: category.id } : {}),
      name: category.name,
      tokens: category.tokens,
      percentage: rowPercentage(category.tokens, windowTokens),
      kind,
      slot: CATEGORY_PLACES[place]!.slot,
      ...(category.children?.length ? { children: category.children } : {}),
      ...(category.childrenRest ? { childrenRest: category.childrenRest } : {})
    }
  }
}

/** The provider's rows, with the used total and free space filled in where it lists neither. */
function contextUsageRows({
  categories,
  usedTokens,
  windowTokens
}: StructuredAgentContextUsage): ContextUsageRow[] {
  const placed = categories.map((category) => categoryRow(category, windowTokens))
  const tokensOf = (kind: ContextUsageRow['kind']): number =>
    placed.reduce((sum, { row }) => sum + (row.kind === kind ? row.tokens : 0), 0)
  if (usedTokens !== null && tokensOf('used') === 0) {
    placed.push(categoryRow({ id: 'used', name: 'Used', tokens: usedTokens }, windowTokens))
  }
  if (
    usedTokens !== null &&
    windowTokens !== null &&
    !placed.some(({ row }) => row.kind === 'free')
  ) {
    const tokens = Math.max(0, windowTokens - usedTokens - tokensOf('buffer'))
    placed.push(categoryRow({ id: 'free_space', name: 'Free space', tokens }, windowTokens))
  }
  return placed
    .filter(({ row }) => row.tokens > 0)
    .sort(
      (left, right) =>
        KIND_ORDER.indexOf(left.row.kind) - KIND_ORDER.indexOf(right.row.kind) ||
        left.place - right.place ||
        right.row.tokens - left.row.tokens
    )
    .map(({ row }) => row)
}

function contextUsageCacheSplit(
  request: StructuredAgentContextUsage['lastRequest']
): ContextUsageCacheSplit | null {
  if (request?.kind !== 'measured') {
    return null
  }
  const { cacheReadTokens: reusedTokens, freshInputTokens: freshTokens } = request
  const total = reusedTokens + freshTokens
  if (total <= 0) {
    return null
  }
  const reusedPercent = toOneDecimal((reusedTokens / total) * 100)
  return {
    reusedTokens,
    freshTokens,
    reusedPercent,
    freshPercent: toOneDecimal(100 - reusedPercent)
  }
}

export function summarizeContextUsage(
  usage: StructuredAgentContextUsage
): NativeChatContextUsageSummary {
  return {
    usedTokens: usage.usedTokens,
    windowTokens: usage.windowTokens,
    percentage: usage.percentage,
    estimated: usage.estimated,
    breakdownEstimated: usage.breakdownEstimated === true,
    rows: contextUsageRows(usage),
    cache: contextUsageCacheSplit(usage.lastRequest)
  }
}

/** The CLI can repeat a category name, so a row's key counts which repeat it is. */
export function keyContextUsageRows<Row extends { name: string }>(
  rows: readonly Row[]
): { key: string; row: Row }[] {
  const seen = new Map<string, number>()
  return rows.map((row) => {
    const repeat = seen.get(row.name) ?? 0
    seen.set(row.name, repeat + 1)
    return { key: `${repeat}:${row.name}`, row }
  })
}

/** `18.6k`, `512.0k`, `1.0M`: always one decimal from a thousand up, so a column of counts lines up.
 *  Capital M, since a lowercase one reads as minutes. */
export function formatContextTokenCountFixed(tokens: number): string {
  const safe = Math.max(0, tokens)
  // Compared after rounding, so 999,960 reads `1.0M` rather than `1000.0k`.
  if (Math.round(safe / 100) >= 10_000) {
    return `${(safe / 1_000_000).toFixed(1)}M`
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1)}k`
  }
  return String(Math.round(safe))
}

/** As above without a trailing zero, for prose: `18.6k`, `512k`, `1M`. */
export function formatContextTokenCount(tokens: number): string {
  return formatContextTokenCountFixed(tokens).replace('.0', '')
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

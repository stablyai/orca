import { isRecord } from '../../validation/record'

// Prompt cache hit rates per run, kept per provider because each reports input differently (#50919).

/** Runs that sent fewer prompt tokens stay out of the headline: a tiny prompt says little about the cache. */
export const PROMPT_CACHE_HEADLINE_MIN_PROMPT_TOKENS = 40_000

export type PromptCacheUsage = {
  provider: string | null
  inputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
}

export type PromptCacheTokens = {
  /** Every prompt token the run sent, cached or not. */
  promptTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export type PromptCacheBucket = {
  runs: number
  promptTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export type PromptCacheSummary = {
  /** Runs that started a provider session, at or over the headline floor. */
  first: PromptCacheBucket
  /** Runs that continued a provider session, at or over the headline floor. */
  resumed: PromptCacheBucket
  /** Runs of either kind under the floor; detail only. */
  short: PromptCacheBucket
  /** Runs whose provider has no cache meter Orca reads; shown as unknown, never as 0%. */
  unknownRuns: number
}

export type PromptCacheRun = {
  resumed: boolean
  /** Null when the provider reports no cache numbers. */
  tokens: PromptCacheTokens | null
}

const count = (value: number | null): number =>
  value !== null && Number.isFinite(value) && value > 0 ? value : 0

/** Null when the provider has no cache meter, so callers show unknown rather than 0%. */
export function promptCacheTokens(usage: PromptCacheUsage): PromptCacheTokens | null {
  if (usage.inputTokens === null || usage.cacheReadTokens === null) {
    return null
  }
  const input = count(usage.inputTokens)
  const read = count(usage.cacheReadTokens)
  switch (usage.provider) {
    case 'claude':
    case 'grok': {
      // Input excludes both cache reads and cache writes (Grok's headless and per-response usage too).
      const write = count(usage.cacheWriteTokens)
      return { promptTokens: input + read + write, cacheReadTokens: read, cacheWriteTokens: write }
    }
    case 'antigravity':
      // agy's per-step input excludes cache reads, and it has no cache-write meter.
      return { promptTokens: input + read, cacheReadTokens: read, cacheWriteTokens: 0 }
    case 'codex':
      // OpenAI-style input already includes the cached tokens, and there is no cache-write meter.
      return { promptTokens: Math.max(input, read), cacheReadTokens: read, cacheWriteTokens: 0 }
    case null:
    default:
      return null
  }
}

export const EMPTY_PROMPT_CACHE_BUCKET: PromptCacheBucket = Object.freeze({
  runs: 0,
  promptTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0
})

function addToBucket(bucket: PromptCacheBucket, add: PromptCacheBucket): PromptCacheBucket {
  return {
    runs: bucket.runs + add.runs,
    promptTokens: bucket.promptTokens + add.promptTokens,
    cacheReadTokens: bucket.cacheReadTokens + add.cacheReadTokens,
    cacheWriteTokens: bucket.cacheWriteTokens + add.cacheWriteTokens
  }
}

export function emptyPromptCacheSummary(): PromptCacheSummary {
  return {
    first: EMPTY_PROMPT_CACHE_BUCKET,
    resumed: EMPTY_PROMPT_CACHE_BUCKET,
    short: EMPTY_PROMPT_CACHE_BUCKET,
    unknownRuns: 0
  }
}

export function summarizePromptCache(runs: Iterable<PromptCacheRun>): PromptCacheSummary {
  const summary = emptyPromptCacheSummary()
  for (const run of runs) {
    if (!run.tokens) {
      summary.unknownRuns++
      continue
    }
    const add = { runs: 1, ...run.tokens }
    const key =
      run.tokens.promptTokens < PROMPT_CACHE_HEADLINE_MIN_PROMPT_TOKENS
        ? 'short'
        : run.resumed
          ? 'resumed'
          : 'first'
    summary[key] = addToBucket(summary[key], add)
  }
  return summary
}

export function mergePromptCacheSummaries(
  summaries: Iterable<PromptCacheSummary>
): PromptCacheSummary {
  const merged = emptyPromptCacheSummary()
  for (const summary of summaries) {
    merged.first = addToBucket(merged.first, summary.first)
    merged.resumed = addToBucket(merged.resumed, summary.resumed)
    merged.short = addToBucket(merged.short, summary.short)
    merged.unknownRuns += summary.unknownRuns
  }
  return merged
}

/** Share of prompt tokens served from cache; null when no run in the bucket sent a prompt. */
export function promptCacheHitRate(bucket: PromptCacheBucket): number | null {
  return bucket.promptTokens > 0 ? bucket.cacheReadTokens / bucket.promptTokens : null
}

/** Cache reads of the headline runs: the prompt tokens the provider did not process again. */
export function promptCacheTokensSaved(summary: PromptCacheSummary): number {
  return summary.first.cacheReadTokens + summary.resumed.cacheReadTokens
}

/** Whether any headline run was measured, so a zero saving is a measured zero. */
export function hasPromptCacheHeadline(summary: PromptCacheSummary): boolean {
  return summary.first.runs + summary.resumed.runs > 0
}

export function hasPromptCacheRuns(summary: PromptCacheSummary): boolean {
  return summary.first.runs + summary.resumed.runs + summary.short.runs + summary.unknownRuns > 0
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isRunCount(value: unknown): value is number {
  return isCount(value) && Number.isInteger(value)
}

function parseBucket(value: unknown): PromptCacheBucket | null {
  if (!isRecord(value)) {
    return null
  }
  const { runs, promptTokens, cacheReadTokens, cacheWriteTokens } = value
  // Cache reads and writes are parts of the prompt, and only runs send one: more is a broken summary.
  return isRunCount(runs) &&
    isCount(promptTokens) &&
    isCount(cacheReadTokens) &&
    isCount(cacheWriteTokens) &&
    cacheReadTokens + cacheWriteTokens <= promptTokens &&
    (runs > 0 || promptTokens === 0)
    ? { runs, promptTokens, cacheReadTokens, cacheWriteTokens }
    : null
}

/** Reads a summary another host sent; null when any part is missing or malformed. */
export function parsePromptCacheSummary(value: unknown): PromptCacheSummary | null {
  if (!isRecord(value)) {
    return null
  }
  const first = parseBucket(value.first)
  const resumed = parseBucket(value.resumed)
  const short = parseBucket(value.short)
  const { unknownRuns } = value
  return first && resumed && short && isRunCount(unknownRuns)
    ? { first, resumed, short, unknownRuns }
    : null
}

/** One host's worker hit rates, per agent the workers ran. */
export type WorkerPromptCacheResult = {
  agents: { agent: string; summary: PromptCacheSummary }[]
  /** More settled Dispatches are being or wait to be recorded; ask again shortly. */
  pending: boolean
}

/** Reads a host's worker hit rates; rows that fail to parse are dropped. */
export function parseWorkerPromptCacheResult(value: unknown): WorkerPromptCacheResult {
  const agents = isRecord(value) && Array.isArray(value.agents) ? value.agents : []
  return {
    pending: isRecord(value) && value.pending === true,
    agents: agents.flatMap((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.agent !== 'string') {
        return []
      }
      const summary = parsePromptCacheSummary(entry.summary)
      return summary ? [{ agent: entry.agent, summary }] : []
    })
  }
}

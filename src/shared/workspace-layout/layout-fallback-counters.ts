// Zero-allocation named counters for main-process fall-back-to-whole branches on the layout path.

const LAYOUT_FALLBACK_COUNTER_NAMES = [
  // Main derived maps: projection, saved partition cache, runtime overlay, shown layouts, surface index, session rows, window drafts, composed window graph.
  'projection.full_route',
  'projection.partition_whole_refresh',
  'projection.unwatched_whole_load',
  'saved_partition.whole_load',
  'runtime_overlay.tombstone_whole_load',
  'runtime_overlay.unindexed_scan',
  'runtime_overlay.transient_collision_whole_load',
  'shown_layouts.full_scan',
  'surface_index.routes_rebuild',
  'surface_index.full_shares_rebuild',
  'surface_index.whole_projection_fallback',
  'session_rows.full_refresh',
  'window_drafts.full_drawn_scan',
  'window_graph.stale_leaves_full_scan',
  'window_graph.processless_leaves_full_scan',
  // Main whole-partition command loads and adoption/fork helpers.
  'command_load.unsliced_command',
  'command_load.slice_fallback',
  'pane_admission.slice_fallback',
  'batch_rename.whole_partition_load',
  'cross_partition_move.whole_partition_load',
  'window_pane_detach.whole_partition_load',
  'chat_tab_changes.whole_partition_load',
  'chat_fork_anchor.whole_partition_load',
  'orphan_adoption.whole_partition_load',
  'serve_browser_layout.whole_partition_fallback',
  // Main whole-view saves and session refs cache.
  'window_view_save.whole_partition_load',
  'window_view_fence.split_whole_load',
  'window_view_fence.partition_ids_whole_load',
  'session_refs_cache.full_scan'
] as const

export type LayoutFallbackCounterName = (typeof LAYOUT_FALLBACK_COUNTER_NAMES)[number]

export type LayoutFallbackCounterDelta = Partial<Record<LayoutFallbackCounterName, number>>

// Shared helpers (e.g. session refs cache) also run in renderers, where nothing reads these counters.
const IS_RENDERER_PROCESS = typeof process === 'undefined' || process.type === 'renderer'

// Fixed-shape numeric object keeps every increment allocation-free and monomorphic.
const counts: Record<LayoutFallbackCounterName, number> = {
  'projection.full_route': 0,
  'projection.partition_whole_refresh': 0,
  'projection.unwatched_whole_load': 0,
  'saved_partition.whole_load': 0,
  'runtime_overlay.tombstone_whole_load': 0,
  'runtime_overlay.unindexed_scan': 0,
  'runtime_overlay.transient_collision_whole_load': 0,
  'shown_layouts.full_scan': 0,
  'surface_index.routes_rebuild': 0,
  'surface_index.full_shares_rebuild': 0,
  'surface_index.whole_projection_fallback': 0,
  'session_rows.full_refresh': 0,
  'window_drafts.full_drawn_scan': 0,
  'window_graph.stale_leaves_full_scan': 0,
  'window_graph.processless_leaves_full_scan': 0,
  'command_load.unsliced_command': 0,
  'command_load.slice_fallback': 0,
  'pane_admission.slice_fallback': 0,
  'batch_rename.whole_partition_load': 0,
  'cross_partition_move.whole_partition_load': 0,
  'window_pane_detach.whole_partition_load': 0,
  'chat_tab_changes.whole_partition_load': 0,
  'chat_fork_anchor.whole_partition_load': 0,
  'orphan_adoption.whole_partition_load': 0,
  'serve_browser_layout.whole_partition_fallback': 0,
  'window_view_save.whole_partition_load': 0,
  'window_view_fence.split_whole_load': 0,
  'window_view_fence.partition_ids_whole_load': 0,
  'session_refs_cache.full_scan': 0
}

export function recordLayoutFallback(name: LayoutFallbackCounterName): void {
  if (IS_RENDERER_PROCESS) {
    return
  }
  counts[name] += 1
}

export type LayoutFallbackWindowTracker = {
  /** Return non-zero deltas since the last read or reset, and advance the baseline. */
  readonly read: () => { total: number; fallbacks: LayoutFallbackCounterDelta } | null
  /** Format non-zero window deltas as span attributes (allocates nothing when zero). */
  readonly readSpanAttributes: () =>
    | { 'layout.fallbackTotal': number; 'layout.fallbacks': string }
    | undefined
  /** Re-baseline in place without allocating; use at quiet window boundaries. */
  readonly reset: () => void
}

/** Zero-allocation-on-quiet tracker for fixed windows (e.g. stall summary windows). */
export function createLayoutFallbackWindowTracker(): LayoutFallbackWindowTracker {
  const baseline: Record<LayoutFallbackCounterName, number> = { ...counts }
  const reset = (): void => {
    for (const name of LAYOUT_FALLBACK_COUNTER_NAMES) {
      baseline[name] = counts[name]
    }
  }
  const read = (): { total: number; fallbacks: LayoutFallbackCounterDelta } | null => {
    if (IS_RENDERER_PROCESS) {
      return null
    }
    let total = 0
    let fallbacks: LayoutFallbackCounterDelta | null = null
    for (const name of LAYOUT_FALLBACK_COUNTER_NAMES) {
      const current = counts[name]
      const delta = current - baseline[name]
      baseline[name] = current
      if (delta > 0) {
        fallbacks ??= {}
        fallbacks[name] = delta
        total += delta
      }
    }
    return fallbacks ? { total, fallbacks } : null
  }
  return {
    reset,
    read,
    readSpanAttributes: () => {
      const delta = read()
      return delta
        ? {
            'layout.fallbackTotal': delta.total,
            'layout.fallbacks': JSON.stringify(delta.fallbacks)
          }
        : undefined
    }
  }
}

/** Stateful delta reader that advances its baseline on each call, for periodic probes/traces. */
export function createLayoutFallbackDeltaReader(): () => {
  total: number
  fallbacks: LayoutFallbackCounterDelta
} | null {
  return createLayoutFallbackWindowTracker().read
}

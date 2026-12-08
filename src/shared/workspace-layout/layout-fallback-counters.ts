// Zero-allocation named counters for every fall-back-to-whole branch on the main-owned layout path.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from './layout-owner-switch'

export const LAYOUT_FALLBACK_COUNTER_NAMES = [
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
  // Main & shared whole-view saves and session refs cache.
  'window_view_save.whole_partition_load',
  'window_view_fence.split_whole_load',
  'window_view_fence.partition_ids_whole_load',
  'session_refs_cache.full_scan',
  'window_view_record.whole_loader_load',
  // Shipped persistence self-healing audits (save-baseline reuse and parts-tree chunk hash cache).
  'save_baseline.in_place_mismatch',
  'parts_tree.chunk_hash_mismatch',
  // Renderer whole-session split, view-record fallbacks, and frame full builds/scans.
  'renderer_save.keyed_write_declined',
  'renderer_save.whole_host_split',
  'renderer_save.whole_snapshot_persist',
  'renderer_save.host_routing_rebuild',
  'renderer_save.partition_index_rebuild',
  'renderer_save.view_record_whole_workspaces',
  'renderer_save.view_record_loader_fallback',
  'renderer_save.whole_field_view_build',
  'renderer_frame.full_build_whole_store',
  'renderer_frame.unframed_entities_full_scan',
  'renderer_frame.shown_outside_full_scan',
  'renderer_frame.pane_tree_redraw_full_scan'
] as const

export type LayoutFallbackCounterName = (typeof LAYOUT_FALLBACK_COUNTER_NAMES)[number]

export type LayoutFallbackCounterSnapshot = Readonly<Record<LayoutFallbackCounterName, number>>

export type LayoutFallbackCounterDelta = Partial<Record<LayoutFallbackCounterName, number>>

export type LayoutFallbackCountersHandle = {
  readonly names: readonly LayoutFallbackCounterName[]
  readonly snapshot: () => LayoutFallbackCounterSnapshot
  readonly nonZero: () => LayoutFallbackCounterDelta
  readonly diff: (
    before: LayoutFallbackCounterSnapshot | null,
    after?: LayoutFallbackCounterSnapshot
  ) => LayoutFallbackCounterDelta
}

declare global {
  var __orcaLayoutFallbacks: LayoutFallbackCountersHandle | undefined
}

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
  'session_refs_cache.full_scan': 0,
  'window_view_record.whole_loader_load': 0,
  'save_baseline.in_place_mismatch': 0,
  'parts_tree.chunk_hash_mismatch': 0,
  'renderer_save.keyed_write_declined': 0,
  'renderer_save.whole_host_split': 0,
  'renderer_save.whole_snapshot_persist': 0,
  'renderer_save.host_routing_rebuild': 0,
  'renderer_save.partition_index_rebuild': 0,
  'renderer_save.view_record_whole_workspaces': 0,
  'renderer_save.view_record_loader_fallback': 0,
  'renderer_save.whole_field_view_build': 0,
  'renderer_frame.full_build_whole_store': 0,
  'renderer_frame.unframed_entities_full_scan': 0,
  'renderer_frame.shown_outside_full_scan': 0,
  'renderer_frame.pane_tree_redraw_full_scan': 0
}

export function recordLayoutFallback(name: LayoutFallbackCounterName): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  counts[name] += 1
}

export function readLayoutFallbackCounter(name: LayoutFallbackCounterName): number {
  return counts[name]
}

export function snapshotLayoutFallbackCounters(): LayoutFallbackCounterSnapshot {
  return { ...counts }
}

export function nonZeroLayoutFallbackCounters(): LayoutFallbackCounterDelta {
  const result: LayoutFallbackCounterDelta = {}
  for (const name of LAYOUT_FALLBACK_COUNTER_NAMES) {
    const value = counts[name]
    if (value > 0) {
      result[name] = value
    }
  }
  return result
}

export function diffLayoutFallbackCounters(
  before: LayoutFallbackCounterSnapshot | null,
  after: LayoutFallbackCounterSnapshot = counts
): LayoutFallbackCounterDelta {
  const result: LayoutFallbackCounterDelta = {}
  for (const name of LAYOUT_FALLBACK_COUNTER_NAMES) {
    const delta = after[name] - (before ? before[name] : 0)
    if (delta > 0) {
      result[name] = delta
    }
  }
  return result
}

export function sumLayoutFallbackCounters(delta: LayoutFallbackCounterDelta): number {
  let total = 0
  for (const name of LAYOUT_FALLBACK_COUNTER_NAMES) {
    const value = delta[name]
    if (value !== undefined) {
      total += value
    }
  }
  return total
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
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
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

/** Stateful non-destructive delta reader for periodic probes/traces. */
export function createLayoutFallbackDeltaReader(): () => {
  total: number
  fallbacks: LayoutFallbackCounterDelta
} | null {
  return createLayoutFallbackWindowTracker().read
}

export function resetLayoutFallbackCounters(): void {
  for (const name of LAYOUT_FALLBACK_COUNTER_NAMES) {
    counts[name] = 0
  }
}

if (ORCA_LAYOUT_OWNER_IS_MAIN) {
  globalThis.__orcaLayoutFallbacks = {
    names: LAYOUT_FALLBACK_COUNTER_NAMES,
    snapshot: snapshotLayoutFallbackCounters,
    nonZero: nonZeroLayoutFallbackCounters,
    diff: diffLayoutFallbackCounters
  }
}

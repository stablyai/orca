export function botSidebarManualSlots(
  saved: readonly { id: string; sidebarOrder?: number; pinned: boolean }[],
  visibleIds: ReadonlySet<string>
): { ids: string[]; slots: number[] } {
  const hasPins = saved.some((row) => row.pinned)
  // Ambiguous legacy ranks cannot reserve pinned slots without changing their saved position.
  if (
    hasPins &&
    saved.some(
      (row, i) =>
        !Number.isFinite(row.sidebarOrder) ||
        row.sidebarOrder! < 0 ||
        (i > 0 && row.sidebarOrder! <= saved[i - 1]!.sidebarOrder!)
    )
  ) {
    return { ids: [], slots: [] }
  }
  const movable = saved.filter((row) => !row.pinned && visibleIds.has(row.id))
  return {
    ids: movable.map((row) => row.id),
    slots: movable.map((row, index) => (hasPins ? row.sidebarOrder! : index))
  }
}

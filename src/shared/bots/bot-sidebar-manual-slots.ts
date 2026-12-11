export type BotManualRow = { id: string; sidebarOrder?: number; pinned: boolean }

export function botSidebarManualSlots(
  saved: readonly BotManualRow[],
  visibleIds: ReadonlySet<string>
) {
  const normalize = saved.some(
    (row, i) =>
      !Number.isFinite(row.sidebarOrder) ||
      row.sidebarOrder! < 0 ||
      (i > 0 && row.sidebarOrder! <= saved[i - 1]!.sidebarOrder!)
  )
  const ranked = saved.map((row, index) => ({
    ...row,
    slot: normalize ? index : row.sidebarOrder!
  }))
  const movable = ranked.filter((row) => !row.pinned && visibleIds.has(row.id))
  return {
    ids: movable.map((row) => row.id),
    slots: movable.map((row) => row.slot),
    tabOrders: movable.map((_, index) => (normalize ? -1 : index)),
    normalization: normalize
      ? ranked
          .filter((row) => row.sidebarOrder !== row.slot)
          .map((row) => ({ id: row.id, sidebarOrder: row.slot }))
      : []
  }
}

export function botSidebarDropWrites(
  manual: ReturnType<typeof botSidebarManualSlots>,
  updates: readonly { groupId: string; tabOrder: number }[]
) {
  if (!updates.length) {
    return []
  }
  const writes = new Map(manual.normalization.map((row) => [row.id, row.sidebarOrder]))
  for (const update of updates) {
    writes.set(update.groupId, manual.slots[update.tabOrder]!)
  }
  return [...writes].map(([id, sidebarOrder]) => ({ id, sidebarOrder }))
}

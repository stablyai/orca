/** The sidebar's top-level sections that can be dragged into a different order. */
export type SidebarSectionId = 'bots' | 'office' | 'projects'

const SECTION_COUNT = 3

/** Office's saved place among the three sections; null keeps its default, right above Projects. */
export function normalizeSidebarOfficeIndex(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < SECTION_COUNT
    ? value
    : null
}

/** All three sections in order: Bots and Projects as `projectsFirst` says, Office at its saved place. */
export function sidebarSectionOrder(
  projectsFirst: boolean,
  officeIndex: number | null
): SidebarSectionId[] {
  const order: SidebarSectionId[] = projectsFirst ? ['projects', 'bots'] : ['bots', 'projects']
  const at = officeIndex ?? order.indexOf('projects')
  order.splice(Math.min(Math.max(at, 0), order.length), 0, 'office')
  return order
}

/** A section header's drag id, as the section it names; the Projects header says `workspaces` when grouped by workspace. */
export function sidebarSectionIdFromDragId(id: unknown): SidebarSectionId | null {
  return id === 'bots' || id === 'office' || id === 'projects'
    ? id
    : id === 'workspaces'
      ? 'projects'
      : null
}

/** Dropping one header on another swaps the two sections; null when nothing moves. */
export function swapSidebarSections(
  order: readonly SidebarSectionId[],
  dragged: SidebarSectionId,
  target: SidebarSectionId
): { projectsFirst: boolean; officeIndex: number } | null {
  const from = order.indexOf(dragged)
  const to = order.indexOf(target)
  if (from === -1 || to === -1 || from === to) {
    return null
  }
  const next = [...order]
  next[from] = target
  next[to] = dragged
  return {
    projectsFirst: next.indexOf('projects') < next.indexOf('bots'),
    officeIndex: next.indexOf('office')
  }
}

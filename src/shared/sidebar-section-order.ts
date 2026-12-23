import { BOTS_GROUP_KEY, PROJECTS_SECTION_GROUP_KEY } from './sidebar-list/sections/group-keys'

export type SidebarSection = 'bots' | 'projects' | 'threads'

/** Primitive fold state so store selectors keep referential stability. */
export function selectSidebarFolds(groups: ReadonlySet<string>): number {
  return (
    (groups.has(PROJECTS_SECTION_GROUP_KEY) ? 1 : 0) |
    (groups.has('threads-section') ? 2 : 0) |
    (groups.has(BOTS_GROUP_KEY) ? 4 : 0)
  )
}

type SavedOrder = { sidebarProjectsFirst: boolean; sidebarThreadsPosition: number }

const THREADS_LAST = 2

/** How many sections sit above Threads; anything unusable keeps it last. */
export function normalizeSidebarThreadsPosition(value: unknown): number {
  return value === 0 || value === 1 ? value : THREADS_LAST
}

export function sidebarSectionOrder(saved: SavedOrder): SidebarSection[] {
  const order: SidebarSection[] = saved.sidebarProjectsFirst
    ? ['projects', 'bots']
    : ['bots', 'projects']
  order.splice(normalizeSidebarThreadsPosition(saved.sidebarThreadsPosition), 0, 'threads')
  return order
}

export function swapSidebarSections(
  saved: SavedOrder,
  a: SidebarSection,
  b: SidebarSection
): SavedOrder {
  const order = sidebarSectionOrder(saved).map((section) =>
    section === a ? b : section === b ? a : section
  )
  return {
    sidebarProjectsFirst: order.indexOf('projects') < order.indexOf('bots'),
    sidebarThreadsPosition: order.indexOf('threads')
  }
}

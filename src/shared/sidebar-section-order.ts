export const SIDEBAR_SECTIONS = ['bots', 'bot-groups', 'projects', 'threads'] as const

export type SidebarSection = (typeof SIDEBAR_SECTIONS)[number]

type SavedOrder = {
  sidebarProjectsFirst: boolean
  sidebarThreadsPosition: number
  sidebarSectionOrder?: readonly SidebarSection[]
}

const THREADS_LAST = 2

const SIDEBAR_SECTION_SET: ReadonlySet<string> = new Set(SIDEBAR_SECTIONS)

function isSidebarSection(value: unknown): value is SidebarSection {
  return typeof value === 'string' && SIDEBAR_SECTION_SET.has(value)
}

/** How many legacy sections sit above Threads; anything unusable keeps it last. */
export function normalizeSidebarThreadsPosition(value: unknown): number {
  return value === 0 || value === 1 ? value : THREADS_LAST
}

/** Validated full section permutation, or undefined when none was explicitly saved. */
export function normalizeSidebarSectionOrder(value: unknown): SidebarSection[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const seen = new Set<SidebarSection>()
  const order: SidebarSection[] = []
  for (const item of value) {
    if (isSidebarSection(item) && !seen.has(item)) {
      seen.add(item)
      order.push(item)
    }
  }
  if (order.length === 0) {
    return undefined
  }
  if (!seen.has('bot-groups')) {
    const botsIndex = order.indexOf('bots')
    if (botsIndex !== -1) {
      order.splice(botsIndex + 1, 0, 'bot-groups')
    } else {
      order.push('bot-groups')
    }
    seen.add('bot-groups')
  }
  for (const section of SIDEBAR_SECTIONS) {
    if (!seen.has(section)) {
      order.push(section)
    }
  }
  return order
}

export function sidebarSectionOrder(saved: SavedOrder): SidebarSection[] {
  const explicit = normalizeSidebarSectionOrder(saved.sidebarSectionOrder)
  if (explicit) {
    return explicit
  }
  const order: SidebarSection[] = saved.sidebarProjectsFirst
    ? ['projects', 'bots', 'bot-groups']
    : ['bots', 'bot-groups', 'projects']
  const legacyThreads = normalizeSidebarThreadsPosition(saved.sidebarThreadsPosition)
  const insertAt =
    legacyThreads === 0 ? 0 : legacyThreads === 1 ? (saved.sidebarProjectsFirst ? 1 : 2) : 3
  order.splice(insertAt, 0, 'threads')
  return order
}

function legacyThreadsPositionOf(order: readonly SidebarSection[]): number {
  const threadsIndex = order.indexOf('threads')
  const projectsIndex = order.indexOf('projects')
  const botsIndex = order.indexOf('bots')
  if (threadsIndex < projectsIndex && threadsIndex < botsIndex) {
    return 0
  }
  if (threadsIndex > projectsIndex && threadsIndex > botsIndex) {
    return THREADS_LAST
  }
  return 1
}

export function swapSidebarSections(
  saved: SavedOrder,
  a: SidebarSection,
  b: SidebarSection
): {
  sidebarProjectsFirst: boolean
  sidebarThreadsPosition: number
  sidebarSectionOrder: SidebarSection[]
} {
  const order = sidebarSectionOrder(saved).map((section) =>
    section === a ? b : section === b ? a : section
  )
  return {
    sidebarProjectsFirst: order.indexOf('projects') < order.indexOf('bots'),
    sidebarThreadsPosition: legacyThreadsPositionOf(order),
    sidebarSectionOrder: order
  }
}

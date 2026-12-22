/** Header plus about one bot row and the gap above the divider, so a dragged-up Bots section stays usable. */
export const SIDEBAR_BOTS_MIN_HEIGHT = 88
const SIDEBAR_BOTS_MAX_STORED_HEIGHT = 4000

/** A saved Bots section cap in px, or null for the default content-sized 40% cap. */
export function normalizeSidebarBotsHeight(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  return Math.min(
    SIDEBAR_BOTS_MAX_STORED_HEIGHT,
    Math.max(SIDEBAR_BOTS_MIN_HEIGHT, Math.round(value))
  )
}

/** Tallest a dragged section may be now: its height, the whole Projects list (leaving the Projects
 *  header), and what the other resizable section can give up above its own minimum. */
export function computeSidebarBotsMaxHeight(
  sectionHeight: number,
  projectsListHeight: number,
  siblingSpare = 0
): number {
  if (!Number.isFinite(sectionHeight) || !Number.isFinite(projectsListHeight)) {
    return SIDEBAR_BOTS_MAX_STORED_HEIGHT
  }
  return Math.max(
    SIDEBAR_BOTS_MIN_HEIGHT,
    sectionHeight + projectsListHeight + Math.max(0, siblingSpare)
  )
}

/** The other section's height while one is dragged to `size`: null (untouched) until the Projects
 *  list is used up, then shrunk by the rest, never below its minimum. `growRoom` is how far the
 *  dragged section's content lets it grow (a content-sized section stops at its rows). */
export function computeSidebarSiblingHeight({
  size,
  sectionStart,
  listStart,
  siblingStart,
  siblingMin,
  growRoom = Infinity
}: {
  size: number
  sectionStart: number
  listStart: number
  siblingStart: number
  siblingMin: number
  growRoom?: number
}): number | null {
  const overflow = Math.min(size, sectionStart + growRoom) - sectionStart - listStart
  if (overflow <= 0 || siblingStart <= siblingMin) {
    return null
  }
  return Math.max(siblingMin, siblingStart - overflow)
}

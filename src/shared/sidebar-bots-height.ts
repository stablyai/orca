/** Header plus about one bot row and the gap above the divider, so a dragged-up Bots section stays usable. */
export const SIDEBAR_BOTS_MIN_HEIGHT = 88
/** The Bots header alone (`min-h-12`): a short window can squeeze the section this far. */
const SIDEBAR_BOTS_MIN_STORED_HEIGHT = 48
/** Threads needs its header (40), one full row (50), sticky Done (36), padding and border (9), rounded up to `min-h-34`. */
export const SIDEBAR_THREADS_MIN_HEIGHT = 136
const SIDEBAR_BOTS_MAX_STORED_HEIGHT = 4000

/** A saved Bots section height in px, or null for the default content-sized 40% cap. */
export function normalizeSidebarBotsHeight(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  return Math.min(
    SIDEBAR_BOTS_MAX_STORED_HEIGHT,
    Math.max(SIDEBAR_BOTS_MIN_STORED_HEIGHT, Math.round(value))
  )
}

/** Tallest a resized section may be now: its height plus the free height (all of the Projects list,
 *  leaving its header) and what the other section can give up above its own minimum. */
export function computeSidebarBotsMaxHeight(
  sectionHeight: number,
  freeHeight: number,
  siblingSpare: number
): number {
  if (!Number.isFinite(sectionHeight) || !Number.isFinite(freeHeight)) {
    return SIDEBAR_BOTS_MAX_STORED_HEIGHT
  }
  // Rounding up would overflow the sidebar by a pixel.
  return Math.max(
    Math.round(sectionHeight),
    Math.floor(sectionHeight + Math.max(0, freeHeight + Math.max(0, siblingSpare)))
  )
}

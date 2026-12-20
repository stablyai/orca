// Why shared: desktop and mobile scroll a long label at the same reading pace, pausing at both ends.
export const SCROLLING_TEXT_SPEED_PX_PER_SECOND = 64
export const SCROLLING_TEXT_HOLD_MS = 1200
// Desktop CSS keyframes hold 10% at each end and travel for 40% each way.
const CSS_TRAVEL_SHARE = 0.4

export function scrollingTextTravelMs(distance: number): number {
  return (Math.max(0, distance) / SCROLLING_TEXT_SPEED_PX_PER_SECOND) * 1000
}

/** One back-and-forth CSS cycle for a label overflowing its box by `distance` px. */
export function scrollingTextCycleMs(distance: number): number {
  return Math.round(scrollingTextTravelMs(distance) / CSS_TRAVEL_SHARE)
}

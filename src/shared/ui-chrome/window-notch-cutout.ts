export type WindowNotchCutout = {
  /** Cutout left edge in window logical DIP coordinates (relative to the window left edge). */
  left: number
  /** Cutout width in logical DIP coordinates. */
  width: number
  /** Cutout height from top edge of the window in logical DIP coordinates. */
  height: number
}

export type DisplayBoundsLike = {
  x: number
  y: number
  width: number
  height: number
}

export type TopBarNotchPlan =
  | { readonly mode: 'none' }
  | { readonly mode: 'covered'; readonly gapWidth: number }
  | { readonly mode: 'leading'; readonly leadingWidth: number }
  | { readonly mode: 'trailing'; readonly trailingWidth: number }
  | {
      readonly mode: 'split-left-tabs'
      readonly leftWidth: number
      readonly gapWidth: number
    }

export const NO_TOP_BAR_NOTCH_PLAN: TopBarNotchPlan = Object.freeze({ mode: 'none' })

/** Small horizontal breathing room added on each side of the hardware cutout. */
export const NOTCH_HORIZONTAL_BUFFER_PX = 4
const MAX_REASONABLE_NOTCH_HEIGHT_PX = 120
const MIN_TABS_SIDE_WIDTH_PX = 180
const MIN_RIGHT_ACTIONS_WIDTH_PX = 76

type RawDisplayNotchEntry = {
  id?: unknown
  x?: unknown
  w?: unknown
  h?: unknown
  top?: unknown
  lx?: unknown
  lw?: unknown
  rx?: unknown
  rw?: unknown
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Parses the JSON output produced by the macOS NSScreen probe.
 * Returns null if the payload is malformed or any notched display lacks valid cutout bounds.
 */
export function parseMacDisplayNotchGeometry(
  raw: string
): Map<number, WindowNotchCutout | null> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return null
  }
  const result = new Map<number, WindowNotchCutout | null>()
  for (const entry of parsed as RawDisplayNotchEntry[]) {
    if (!entry || typeof entry !== 'object') {
      return null
    }
    const { id, x, w, h, top, lx, lw, rx, rw } = entry
    if (
      !isFiniteNumber(id) ||
      !isFiniteNumber(x) ||
      !isFiniteNumber(w) ||
      !isFiniteNumber(h) ||
      !isFiniteNumber(top) ||
      w <= 0 ||
      h <= 0 ||
      top < 0 ||
      top > MAX_REASONABLE_NOTCH_HEIGHT_PX
    ) {
      return null
    }
    if (top === 0) {
      result.set(id, null)
      continue
    }
    if (
      !isFiniteNumber(lx) ||
      !isFiniteNumber(lw) ||
      !isFiniteNumber(rx) ||
      !isFiniteNumber(rw) ||
      lw <= 0 ||
      rw <= 0
    ) {
      return null
    }
    const rawLeft = lx - x + lw
    const rawRight = rx - x
    if (rawRight <= rawLeft || rawLeft < 0 || rawRight > w) {
      return null
    }
    const bufferedLeft = Math.max(0, rawLeft - NOTCH_HORIZONTAL_BUFFER_PX)
    const bufferedRight = Math.min(w, rawRight + NOTCH_HORIZONTAL_BUFFER_PX)
    result.set(id, {
      left: bufferedLeft,
      width: bufferedRight - bufferedLeft,
      height: top
    })
  }
  return result
}

/**
 * Projects a display-local notch cutout into window-local logical DIP coordinates.
 * Returns null if the display has no notch or the window does not horizontally intersect it.
 */
export function resolveNotchCutoutForWindow(
  displayBounds: DisplayBoundsLike,
  windowBounds: DisplayBoundsLike,
  displayCutout: WindowNotchCutout | null
): WindowNotchCutout | null {
  if (!displayCutout || displayCutout.width <= 0 || displayCutout.height <= 0) {
    return null
  }
  const offsetX = windowBounds.x - displayBounds.x
  const winLeft = displayCutout.left - offsetX
  const winRight = winLeft + displayCutout.width
  const clampedLeft = Math.max(0, winLeft)
  const clampedRight = Math.min(windowBounds.width, winRight)
  if (clampedRight <= clampedLeft) {
    return null
  }
  return {
    left: clampedLeft,
    width: clampedRight - clampedLeft,
    height: displayCutout.height
  }
}

export function notchCutoutsEqual(
  a: WindowNotchCutout | null,
  b: WindowNotchCutout | null
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b) {
    return false
  }
  return a.left === b.left && a.width === b.width && a.height === b.height
}

/**
 * Computes how a top-edge bar spanning [rowLeft, rowLeft + rowWidth] in CSS px should partition
 * itself so no tab or interactive control sits behind the notch cutout.
 */
export function computeTopBarNotchPlan(
  rowLeft: number,
  rowWidth: number,
  cutout: WindowNotchCutout | null,
  zoomFactor = 1
): TopBarNotchPlan {
  if (
    !cutout ||
    cutout.width <= 0 ||
    rowWidth <= 0 ||
    !Number.isFinite(zoomFactor) ||
    zoomFactor <= 0
  ) {
    return NO_TOP_BAR_NOTCH_PLAN
  }
  const notchLeft = cutout.left / zoomFactor
  const notchRight = (cutout.left + cutout.width) / zoomFactor
  const rowRight = rowLeft + rowWidth
  if (notchRight <= rowLeft || notchLeft >= rowRight) {
    return NO_TOP_BAR_NOTCH_PLAN
  }
  if (notchLeft <= rowLeft && notchRight >= rowRight) {
    return { mode: 'covered', gapWidth: rowWidth }
  }
  if (notchLeft <= rowLeft) {
    return { mode: 'leading', leadingWidth: notchRight - rowLeft }
  }
  if (notchRight >= rowRight) {
    return { mode: 'trailing', trailingWidth: rowRight - notchLeft }
  }
  const leftSpace = notchLeft - rowLeft
  const rightSpace = rowRight - notchRight
  if (leftSpace < MIN_TABS_SIDE_WIDTH_PX && rightSpace > leftSpace) {
    return { mode: 'leading', leadingWidth: notchRight - rowLeft }
  }
  if (rightSpace < MIN_RIGHT_ACTIONS_WIDTH_PX) {
    return { mode: 'trailing', trailingWidth: rowRight - notchLeft }
  }
  return {
    mode: 'split-left-tabs',
    leftWidth: leftSpace,
    gapWidth: notchRight - notchLeft
  }
}

export function topBarNotchPlansEqual(a: TopBarNotchPlan, b: TopBarNotchPlan): boolean {
  if (a.mode !== b.mode) {
    return false
  }
  switch (a.mode) {
    case 'none':
      return true
    case 'covered':
      return a.gapWidth === (b as typeof a).gapWidth
    case 'leading':
      return a.leadingWidth === (b as typeof a).leadingWidth
    case 'trailing':
      return a.trailingWidth === (b as typeof a).trailingWidth
    case 'split-left-tabs':
      return a.leftWidth === (b as typeof a).leftWidth && a.gapWidth === (b as typeof a).gapWidth
  }
}

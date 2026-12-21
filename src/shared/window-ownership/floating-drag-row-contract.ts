/** Off on Windows until checked on a real machine with mixed scaling. Linux keeps the outline and label. */
export const FLOATING_DRAG_ROW_PLATFORMS: readonly string[] = ['darwin']

export const FLOATING_DRAG_ROW_FRAME_NAME = 'orca-floating-drag-row'
export const OWNERSHIP_FLOATING_ROW_CHANNEL = 'ownership:floatingRow'
export const OWNERSHIP_FLOATING_ROW_EVENT_CHANNEL = 'ownership:floatingRowEvent'

/** Sizes and offsets are page pixels; main applies the page's zoom. */
export type FloatingRowPlacement = {
  /** The pointer on screen as the page saw it; main prefers its own cursor reading. */
  readonly pointer: { readonly x: number; readonly y: number }
  /** Where the pointer sits inside the floating window. */
  readonly grabX: number
  readonly grabY: number
  readonly width: number
  readonly height: number
}

export type FloatingRowMessage =
  | ({ readonly type: 'place' } & FloatingRowPlacement)
  | { readonly type: 'hide' }
  | { readonly type: 'alive' }

export type FloatingRowEvent =
  | { readonly type: 'shown' }
  | { readonly type: 'ping' }
  | { readonly type: 'refused'; readonly refused: boolean }

const MAX_SIDE_PX = 4096

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

export function parseFloatingRowMessage(raw: unknown): FloatingRowMessage | null {
  if (typeof raw !== 'object' || raw === null || !('type' in raw)) {
    return null
  }
  if (raw.type === 'hide' || raw.type === 'alive') {
    return { type: raw.type }
  }
  if (raw.type !== 'place') {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every field is checked below before use.
  const { pointer, grabX, grabY, width, height } = raw as Partial<FloatingRowPlacement>
  if (
    !isFiniteNumber(pointer?.x) ||
    !isFiniteNumber(pointer.y) ||
    !isFiniteNumber(grabX) ||
    !isFiniteNumber(grabY) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_SIDE_PX ||
    height > MAX_SIDE_PX
  ) {
    return null
  }
  return {
    type: 'place',
    pointer: { x: pointer.x, y: pointer.y },
    grabX,
    grabY,
    width,
    height
  }
}

export function floatingRowBounds(
  pointer: { readonly x: number; readonly y: number },
  placement: Pick<FloatingRowPlacement, 'grabX' | 'grabY' | 'width' | 'height'>,
  zoom: number
): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.round(pointer.x - placement.grabX * zoom),
    y: Math.round(pointer.y - placement.grabY * zoom),
    width: Math.ceil(placement.width * zoom),
    height: Math.ceil(placement.height * zoom)
  }
}

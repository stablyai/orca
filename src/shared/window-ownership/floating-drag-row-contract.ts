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

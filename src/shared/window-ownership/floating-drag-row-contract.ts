/** Off on Windows until checked on a real machine with mixed scaling. Linux keeps the outline and label. */
export const FLOATING_DRAG_ROW_PLATFORMS: readonly string[] = ['darwin']

const FRAME_NAME_PREFIX = 'orca-floating-drag-row-'

/** The window's name says which drag it belongs to, so a late message can't act on the next one. */
export const floatingDragRowFrameName = (drag: number): string => `${FRAME_NAME_PREFIX}${drag}`

export function dragOfFloatingRowFrame(frameName: string): number | null {
  const id = frameName.startsWith(FRAME_NAME_PREFIX) && frameName.slice(FRAME_NAME_PREFIX.length)
  return id && /^\d{1,9}$/.test(id) ? Number(id) : null
}

export const OWNERSHIP_FLOATING_ROW_CHANNEL = 'ownership:floatingRow'
export const OWNERSHIP_FLOATING_ROW_EVENT_CHANNEL = 'ownership:floatingRowEvent'

/** Sizes and offsets are page pixels; main applies the page's zoom. */
export type FloatingRowPlacement = {
  /** The pointer on screen as the page saw it; main prefers its own cursor reading during the drag. */
  readonly pointer: { readonly x: number; readonly y: number }
  /** Where the pointer sits inside the floating window. */
  readonly grabX: number
  readonly grabY: number
  readonly width: number
  readonly height: number
  /** The row was let go at `pointer` and stays there, wherever the cursor has gone since. */
  readonly released: boolean
}

export type FloatingRowMessage = { readonly drag: number } & (
  | ({ readonly type: 'place' } & FloatingRowPlacement)
  | { readonly type: 'hide' }
  | { readonly type: 'alive' }
)

/** What letting go here does: the item moves, slides back into its list, or can't go there at all. */
export type FloatingRowOutcome = 'moves' | 'returns' | 'refused'

export type FloatingRowNotice =
  | { readonly type: 'shown' }
  | { readonly type: 'ping' }
  | { readonly type: 'outcome'; readonly outcome: FloatingRowOutcome }
  /** The window is gone, whatever the reason; the page shows its own row again. */
  | { readonly type: 'closed' }

export type FloatingRowEvent = { readonly drag: number } & FloatingRowNotice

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

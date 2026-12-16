import type { RightSidebarPosition } from './ui-chrome-types'

type SidebarSizeLimits = {
  minSize: number
  maxPersistedSize: number
}

export const LEFT_SIDEBAR_WIDTH_LIMITS = { minSize: 220, maxPersistedSize: 500 }

// Right reserves horizontal space for the workbench, bottom reserves vertical space.
export const RIGHT_SIDEBAR_SIZE_LIMITS = {
  right: { minSize: 220, maxPersistedSize: 4000, minWorkspaceSize: 320, fallbackMaxSize: 2000 },
  bottom: { minSize: 220, maxPersistedSize: 4000, minWorkspaceSize: 320, fallbackMaxSize: 2000 }
} satisfies Record<
  RightSidebarPosition,
  SidebarSizeLimits & {
    minWorkspaceSize: number
    fallbackMaxSize: number
  }
>

export function clampPersistedSidebarSize(
  value: unknown,
  { minSize, maxPersistedSize }: SidebarSizeLimits
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.min(maxPersistedSize, Math.max(minSize, value))
}

/** Clamp only the rendered size so growing the window restores the user's saved size. */
export function resolveRightSidebarSize({
  position,
  savedSize,
  viewportSize,
  occupiedWidth
}: {
  position: RightSidebarPosition
  savedSize: number
  viewportSize: number
  occupiedWidth: number
}): { minSize: number; maxSize: number; size: number } {
  const limits = RIGHT_SIDEBAR_SIZE_LIMITS[position]
  const { minSize, minWorkspaceSize, maxPersistedSize, fallbackMaxSize } = limits
  let maxSize = fallbackMaxSize
  if (Number.isFinite(viewportSize)) {
    if (position === 'bottom') {
      // Share a short shell in proportion to the panel and workspace minimums.
      const height = Math.max(0, viewportSize)
      const sharedMinimum = Math.floor((height * minSize) / (minSize + minWorkspaceSize))
      maxSize = Math.min(maxPersistedSize, Math.max(height - minWorkspaceSize, sharedMinimum))
    } else {
      maxSize = Math.max(minSize, viewportSize - minWorkspaceSize - occupiedWidth)
    }
  }
  const renderedMin = Math.min(minSize, maxSize)
  return {
    minSize: renderedMin,
    maxSize,
    size: Math.min(maxSize, Math.max(renderedMin, savedSize))
  }
}

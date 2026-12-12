export type BackgroundImageArea = 'left' | 'right' | 'center'

/** Settings owned by the multi-area background image feature. */
export type BackgroundImageSettings = {
  /** Shared image path; used by every area unless mode is separate. */
  sidebarBackgroundImage?: string
  /** Absent = shared. */
  backgroundImageMode?: 'shared' | 'separate'
  backgroundImages?: { left?: string; right?: string; center?: string }
  /** Bumped on image selection so re-selecting the same path reloads an overwritten file. */
  backgroundImageRevision?: number
}

/** How much of the terminal/chat surface stays opaque over a picture; the rest shows the image. */
export const AUTO_BACKGROUND_IMAGE_OPACITY = 0.8

/** The image path painted behind one area. Separate mode never falls back to the shared image. */
export function resolveBackgroundImagePath(
  settings: Partial<BackgroundImageSettings> | null | undefined,
  area: BackgroundImageArea
): string | undefined {
  if (!settings) {
    return undefined
  }
  const path =
    settings.backgroundImageMode === 'separate'
      ? settings.backgroundImages?.[area]
      : settings.sidebarBackgroundImage
  return path || undefined
}

export function resolveBackgroundImagePaths(
  settings: Partial<BackgroundImageSettings> | null | undefined
): Record<BackgroundImageArea, string | undefined> {
  return {
    left: resolveBackgroundImagePath(settings, 'left'),
    right: resolveBackgroundImagePath(settings, 'right'),
    center: resolveBackgroundImagePath(settings, 'center')
  }
}

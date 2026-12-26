export const MIN_PAN_ZOOM = 0.25
export const MAX_PAN_ZOOM = 8
export const PAN_ZOOM_SURFACE_PADDING = 16

export type PanZoomSize = { width: number; height: number }
export type PanZoomPoint = { x: number; y: number }
/** Viewport pixels along each edge covered by chrome; contained content can still pan clear of them. */
export type PanZoomInsets = { top: number; right: number; bottom: number; left: number }

/** `center` is the content point, in natural units, shown at the middle of the viewport. */
export type PanZoomView = { zoom: number; center: PanZoomPoint }

export function getPanZoomFitScale(
  content: PanZoomSize,
  viewport: PanZoomSize,
  padding = PAN_ZOOM_SURFACE_PADDING,
  upscale = false,
  insets: PanZoomInsets = NO_INSETS
): number {
  const innerWidth = viewport.width - insets.left - insets.right
  const innerHeight = viewport.height - insets.top - insets.bottom
  const basisWidth = innerWidth > 0 ? innerWidth : viewport.width
  const basisHeight = innerHeight > 0 ? innerHeight : viewport.height
  // Shrink padding continuously below 4x padding so fitted scale stays monotonic on short stages.
  const availableWidth = basisWidth - Math.min(padding, basisWidth / 4) * 2
  const availableHeight = basisHeight - Math.min(padding, basisHeight / 4) * 2
  if (content.width <= 0 || content.height <= 0 || availableWidth <= 0 || availableHeight <= 0) {
    return 1
  }
  const fill = Math.min(availableWidth / content.width, availableHeight / content.height)
  return upscale ? fill : Math.min(1, fill)
}

export function getFittedPanZoomView(content: PanZoomSize): PanZoomView {
  return { zoom: 1, center: { x: content.width / 2, y: content.height / 2 } }
}

export function getMaxPanZoom(fitScale: number): number {
  // Why: zoom is relative to the fit, so content fitted far below 1 needs more headroom to reach natural size.
  return Math.max(MAX_PAN_ZOOM, 1 / fitScale)
}

export function getMinPanZoom(fitScale: number): number {
  // Why: a vector fitted far above its natural size must still be able to reach actual size.
  return Math.min(MIN_PAN_ZOOM, 1 / fitScale)
}

/** A resize can leave the `current` zoom past a limit. It may stay there: a clamp back would shrink the
 *  content under fingers that spread, or enlarge it under fingers that close. */
export function clampPanZoom(
  zoom: number,
  current: number,
  fitScale: number,
  maxZoom = getMaxPanZoom(fitScale)
): number {
  const min = Math.min(getMinPanZoom(fitScale), current)
  const max = Math.max(maxZoom, current)
  return Math.min(max, Math.max(min, zoom))
}

const NO_INSETS: PanZoomInsets = { top: 0, right: 0, bottom: 0, left: 0 }

/** With `visible`, content stops at the viewport edges past the insets and stays centered between them while it fits. */
function clampAxis(
  center: number,
  content: number,
  visible: number | null,
  before: number,
  after: number
): number {
  if (visible === null) {
    // Keeping the center on the content means it can never be dragged out of reach.
    return Math.min(content, Math.max(0, center))
  }
  if (content <= visible - before - after) {
    return (content + after - before) / 2
  }
  return Math.min(content - visible / 2 + after, Math.max(visible / 2 - before, center))
}

function clampPanZoomCenter(
  center: PanZoomPoint,
  content: PanZoomSize,
  containIn: PanZoomSize | null,
  scale: number,
  insets: PanZoomInsets = NO_INSETS
): PanZoomPoint {
  return {
    x: clampAxis(
      center.x,
      content.width,
      containIn && containIn.width / scale,
      insets.left / scale,
      insets.right / scale
    ),
    y: clampAxis(
      center.y,
      content.height,
      containIn && containIn.height / scale,
      insets.top / scale,
      insets.bottom / scale
    )
  }
}

/** Moves the content by a distance in viewport pixels. */
export function panView(
  view: PanZoomView,
  delta: PanZoomPoint,
  scale: number,
  content: PanZoomSize,
  /** The viewport to keep the content's edges inside, or null to only keep it reachable. */
  containIn: PanZoomSize | null = null,
  insets?: PanZoomInsets
): PanZoomView {
  return {
    zoom: view.zoom,
    center: clampPanZoomCenter(
      {
        x: view.center.x - delta.x / scale,
        y: view.center.y - delta.y / scale
      },
      content,
      containIn,
      scale,
      insets
    )
  }
}

/** Zooms while keeping the content point under `anchor` (viewport pixels) where it is. */
export function zoomViewAt({
  view,
  nextZoom,
  anchor,
  target = anchor,
  viewport,
  fitScale,
  content,
  contain = false,
  insets,
  maxZoom
}: {
  view: PanZoomView
  nextZoom: number
  anchor: PanZoomPoint
  /** Where the content under `anchor` ends up; a pinch whose fingers moved lands it at their new midpoint. */
  target?: PanZoomPoint
  viewport: PanZoomSize
  fitScale: number
  content: PanZoomSize
  contain?: boolean
  insets?: PanZoomInsets
  maxZoom?: number
}): PanZoomView {
  const zoom = clampPanZoom(nextZoom, view.zoom, fitScale, maxZoom)
  const from = { x: anchor.x - viewport.width / 2, y: anchor.y - viewport.height / 2 }
  const to = { x: target.x - viewport.width / 2, y: target.y - viewport.height / 2 }
  const scale = fitScale * view.zoom
  const nextScale = fitScale * zoom
  return {
    zoom,
    center: clampPanZoomCenter(
      {
        x: view.center.x + from.x / scale - to.x / nextScale,
        y: view.center.y + from.y / scale - to.y / nextScale
      },
      content,
      contain ? viewport : null,
      nextScale,
      insets
    )
  }
}

/** Re-applies edge containment after the viewport or fit changed, e.g. on rotation or a pane resize. */
export function containPanZoomView(
  view: PanZoomView,
  {
    content,
    viewport,
    fitScale,
    insets
  }: { content: PanZoomSize; viewport: PanZoomSize; fitScale: number; insets?: PanZoomInsets }
): PanZoomView {
  const scale = fitScale * view.zoom
  return {
    zoom: view.zoom,
    center: clampPanZoomCenter(view.center, content, viewport, scale, insets)
  }
}

export function getPanZoomViewOffset(
  view: PanZoomView,
  viewport: PanZoomSize,
  scale: number
): PanZoomPoint {
  return {
    x: viewport.width / 2 - view.center.x * scale,
    y: viewport.height / 2 - view.center.y * scale
  }
}

/**
 * Whether a drag can move the content: some axis is larger than the viewport it is contained in,
 * so containment still leaves the center free. Centered in both axes, a drag pans nowhere.
 */
export function canPanPanZoomView(
  view: PanZoomView,
  {
    content,
    viewport,
    fitScale,
    contain,
    insets
  }: {
    content: PanZoomSize
    viewport: PanZoomSize
    fitScale: number
    contain: boolean
    insets?: PanZoomInsets
  }
): boolean {
  if (!contain) {
    return true
  }
  const scale = fitScale * view.zoom
  const pad = insets ?? { top: 0, right: 0, bottom: 0, left: 0 }
  return (
    content.width * scale > viewport.width - pad.left - pad.right ||
    content.height * scale > viewport.height - pad.top - pad.bottom
  )
}

/** Whether a viewport point lands on the content drawn at this offset and scale. */
export function isPointOnPanZoomContent(
  point: PanZoomPoint,
  offset: PanZoomPoint,
  content: PanZoomSize,
  scale: number
): boolean {
  return (
    point.x >= offset.x &&
    point.x <= offset.x + content.width * scale &&
    point.y >= offset.y &&
    point.y <= offset.y + content.height * scale
  )
}

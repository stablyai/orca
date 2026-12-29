import { expect, it } from 'vitest'
import {
  containPanZoomView,
  getFittedPanZoomView,
  getPanZoomFitScale,
  zoomViewAt
} from './pan-zoom-view'

it('never zooms the other way after a resize leaves the view outside the new bounds', () => {
  // Why: after narrowing the pane, Zoom Out on an icon at actual size clamped up and enlarged it.
  const content = { width: 64, height: 64 }
  const pane = (width: number) => {
    const viewport = { width, height: 720 }
    const fitScale = getPanZoomFitScale(content, viewport, undefined, true)
    return { content, viewport, fitScale, contain: true, anchor: { x: width / 2, y: 360 } }
  }
  const wide = pane(672)
  const narrow = pane(352)
  const actualSize = zoomViewAt({
    ...wide,
    view: getFittedPanZoomView(content),
    nextZoom: 1 / wide.fitScale
  })
  const view = containPanZoomView(actualSize, narrow)

  expect(zoomViewAt({ ...narrow, view, nextZoom: view.zoom * 0.8 }).zoom).toBe(view.zoom)
})

import { describe, expect, it } from 'vitest'
import {
  canPanPanZoomView,
  containPanZoomView,
  getFittedPanZoomView,
  getPanZoomViewOffset,
  panView,
  type PanZoomInsets,
  type PanZoomSize,
  type PanZoomView
} from './pan-zoom-view'

const viewport: PanZoomSize = { width: 400, height: 800 }
const content: PanZoomSize = { width: 400, height: 200 }
const fitScale = 1
const insets: PanZoomInsets = { top: 120, right: 10, bottom: 30, left: 20 }

function edges(view: PanZoomView) {
  const scale = fitScale * view.zoom
  const offset = getPanZoomViewOffset(view, viewport, scale)
  return {
    top: offset.y,
    bottom: offset.y + content.height * scale,
    left: offset.x,
    right: offset.x + content.width * scale
  }
}

function dragFar(delta: { x: number; y: number }) {
  const zoomed = { zoom: 8, center: getFittedPanZoomView(content).center }
  return edges(panView(zoomed, delta, fitScale * zoomed.zoom, content, viewport, insets))
}

describe('pan-zoom containment insets', () => {
  it('lets zoomed content pan its edges out from under the insets', () => {
    expect(dragFar({ x: 1e5, y: 1e5 })).toMatchObject({ top: 120, left: 20 })
    expect(dragFar({ x: -1e5, y: -1e5 })).toMatchObject({ bottom: 770, right: 390 })
  })

  it('centers content that fits between the insets', () => {
    const small = { width: 100, height: 200 }
    const fitted = containPanZoomView(getFittedPanZoomView(small), {
      content: small,
      viewport,
      fitScale,
      insets
    })
    const offset = getPanZoomViewOffset(fitted, viewport, fitScale)
    expect(offset.y).toBe(120 + (800 - 120 - 30 - 200) / 2)
    expect(offset.x).toBe(20 + (400 - 20 - 10 - 100) / 2)
  })
})

describe('canPanPanZoomView', () => {
  const square = { width: 100, height: 100 }
  const centred = getFittedPanZoomView(square)

  it('pans uncontained content at any zoom', () => {
    expect(canPanPanZoomView(centred, square, viewport, fitScale, false)).toBe(true)
  })

  it('cannot pan content that fits the contained viewport', () => {
    // Actual size of a 100x100 image inside a 500x500 viewport: dragging moves nothing.
    const contained: PanZoomSize = { width: 500, height: 500 }
    expect(canPanPanZoomView(centred, square, contained, fitScale, true)).toBe(false)
  })

  it('pans once an axis is larger than the contained viewport', () => {
    const view = { zoom: 8, center: centred.center }
    expect(canPanPanZoomView(view, square, viewport, fitScale, true)).toBe(true)
  })

  it('counts the insets when deciding whether the content fits', () => {
    const contained: PanZoomSize = { width: 130, height: 130 }
    expect(canPanPanZoomView(centred, square, contained, fitScale, true)).toBe(false)
    // The insets shrink the visible area below the content, so it can pan again.
    expect(canPanPanZoomView(centred, square, contained, fitScale, true, insets)).toBe(true)
  })
})

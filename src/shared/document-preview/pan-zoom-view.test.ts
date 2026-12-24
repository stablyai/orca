import { describe, expect, it } from 'vitest'
import {
  canPanPanZoomView,
  containPanZoomView,
  getFittedPanZoomView,
  getPanZoomFitScale,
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

  it('fits tall content inside top and bottom chrome insets without clipping', () => {
    const narrowStage: PanZoomSize = { width: 440, height: 368 }
    const tallImage: PanZoomSize = { width: 800, height: 1400 }
    const chromeInsets: PanZoomInsets = { top: 44, right: 0, bottom: 64, left: 0 }
    const scale = getPanZoomFitScale(tallImage, narrowStage, 20, false, chromeInsets)
    const fitted = containPanZoomView(getFittedPanZoomView(tallImage), {
      content: tallImage,
      viewport: narrowStage,
      fitScale: scale,
      insets: chromeInsets
    })
    const offset = getPanZoomViewOffset(fitted, narrowStage, scale)
    expect(offset.y).toBeGreaterThanOrEqual(chromeInsets.top)
    expect(offset.y + tallImage.height * scale).toBeLessThanOrEqual(
      narrowStage.height - chromeInsets.bottom + 1e-6
    )
  })

  it('scales monotonically across small stages without snapping to 1:1', () => {
    const largeImage: PanZoomSize = { width: 1200, height: 800 }
    const chromeInsets: PanZoomInsets = { top: 44, right: 0, bottom: 64, left: 0 }
    let previous = 0
    for (let height = 112; height <= 368; height += 1) {
      const scale = getPanZoomFitScale(largeImage, { width: 440, height }, 20, false, chromeInsets)
      expect(scale).toBeGreaterThanOrEqual(previous)
      expect(largeImage.height * scale).toBeLessThanOrEqual(height - 108 + 1e-6)
      previous = scale
    }
    expect(
      getPanZoomFitScale(largeImage, { width: 440, height: 124 }, 20, false, chromeInsets)
    ).toBeCloseTo(8 / 800, 6)
  })
})

describe('canPanPanZoomView', () => {
  const square = { width: 100, height: 100 }
  const centred = getFittedPanZoomView(square)

  it('pans uncontained content at any zoom', () => {
    expect(
      canPanPanZoomView(centred, { content: square, viewport, fitScale, contain: false })
    ).toBe(true)
  })

  it('cannot pan content that fits the contained viewport', () => {
    // Actual size of a 100x100 image inside a 500x500 viewport: dragging moves nothing.
    const contained: PanZoomSize = { width: 500, height: 500 }
    expect(
      canPanPanZoomView(centred, { content: square, viewport: contained, fitScale, contain: true })
    ).toBe(false)
  })

  it('pans once an axis is larger than the contained viewport', () => {
    const view = { zoom: 8, center: centred.center }
    expect(canPanPanZoomView(view, { content: square, viewport, fitScale, contain: true })).toBe(
      true
    )
  })

  it('counts the insets when deciding whether the content fits', () => {
    const contained: PanZoomSize = { width: 130, height: 130 }
    expect(
      canPanPanZoomView(centred, { content: square, viewport: contained, fitScale, contain: true })
    ).toBe(false)
    // The insets shrink the visible area below the content, so it can pan again.
    expect(
      canPanPanZoomView(centred, {
        content: square,
        viewport: contained,
        fitScale,
        contain: true,
        insets
      })
    ).toBe(true)
  })
})

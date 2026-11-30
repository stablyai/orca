import { describe, expect, it } from 'vitest'
import {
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

function dragFar(delta: { x: number; y: number }, chrome?: PanZoomInsets) {
  const zoomed = { zoom: 8, center: getFittedPanZoomView(content).center }
  return edges(panView(zoomed, delta, fitScale * zoomed.zoom, content, viewport, chrome))
}

describe('pan-zoom containment insets', () => {
  it('lets zoomed content pan its edges out from under the insets', () => {
    expect(dragFar({ x: 1e5, y: 1e5 }, insets)).toMatchObject({ top: 120, left: 20 })
    expect(dragFar({ x: -1e5, y: -1e5 }, insets)).toMatchObject({ bottom: 770, right: 390 })
  })

  it('keeps edges at the viewport without insets', () => {
    expect(dragFar({ x: 1e5, y: 1e5 })).toMatchObject({ top: 0, left: 0 })
    expect(dragFar({ x: -1e5, y: -1e5 })).toMatchObject({ bottom: 800, right: 400 })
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

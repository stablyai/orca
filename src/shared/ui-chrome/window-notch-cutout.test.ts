import { describe, expect, it } from 'vitest'
import {
  computeTopBarNotchPlan,
  parseMacDisplayNotchGeometry,
  resolveNotchCutoutForWindow
} from './window-notch-cutout'

describe('window-notch-cutout', () => {
  it('parses notched and non-notched macOS display payloads with display-local offsets', () => {
    const raw = JSON.stringify([
      { id: 1, x: 0, w: 1470, h: 956, top: 32, lx: 0, lw: 645.5, rx: 824.5, rw: 645.5 },
      { id: 2, x: 1470, w: 1920, h: 1080, top: 0, lx: 0, lw: 0, rx: 0, rw: 0 },
      { id: 3, x: -1512, w: 1512, h: 982, top: 37, lx: -1512, lw: 660, rx: -660, rw: 660 }
    ])

    const map = parseMacDisplayNotchGeometry(raw)
    expect(map).not.toBeNull()
    expect(map?.get(1)).toEqual({ left: 641.5, width: 187, height: 32 })
    expect(map?.get(2)).toBeNull()
    expect(map?.get(3)).toEqual({ left: 656, width: 200, height: 37 })
  })

  it('rejects malformed payloads or notched displays missing auxiliary cutout bounds', () => {
    expect(parseMacDisplayNotchGeometry('not-json')).toBeNull()
    expect(parseMacDisplayNotchGeometry('[]')).toBeNull()
    expect(
      parseMacDisplayNotchGeometry(
        JSON.stringify([{ id: 1, x: 0, w: 1470, h: 956, top: 32, lx: 0, lw: 0, rx: 0, rw: 0 }])
      )
    ).toBeNull()
    expect(
      parseMacDisplayNotchGeometry(
        JSON.stringify([
          { id: 1, x: 0, w: 1470, h: 956, top: 32, lx: 0, lw: 900, rx: 800, rw: 670 }
        ])
      )
    ).toBeNull()
    expect(
      parseMacDisplayNotchGeometry(
        JSON.stringify([
          { id: 1, x: 0, w: 1470, h: 956, top: 300, lx: 0, lw: 645, rx: 825, rw: 645 }
        ])
      )
    ).toBeNull()
  })

  it('projects cutouts into window-local coordinates and drops non-overlapping windows', () => {
    const display = { x: 100, y: 0, width: 1470, height: 956 }
    const cutout = { left: 641.5, width: 187, height: 32 }

    expect(
      resolveNotchCutoutForWindow(display, { x: 100, y: 0, width: 1470, height: 956 }, cutout)
    ).toEqual(cutout)
    expect(
      resolveNotchCutoutForWindow(display, { x: 300, y: 0, width: 1000, height: 956 }, cutout)
    ).toEqual({ left: 441.5, width: 187, height: 32 })
    expect(
      resolveNotchCutoutForWindow(display, { x: 100, y: 0, width: 500, height: 956 }, cutout)
    ).toBeNull()
    expect(resolveNotchCutoutForWindow(display, display, null)).toBeNull()
  })

  it('partitions top bars without allowing tabs or controls into the notch area', () => {
    const notch = { left: 641.5, width: 187, height: 32 }

    // Non-overlapping or absent cutout
    expect(computeTopBarNotchPlan(260, 1210, null, 1)).toEqual({ mode: 'none' })
    expect(computeTopBarNotchPlan(0, 500, notch, 1)).toEqual({ mode: 'none' })

    // Sidebar open (260px): split tabs left, gap in notch, actions right
    expect(computeTopBarNotchPlan(260, 1210, notch, 1)).toEqual({
      mode: 'split-left-tabs',
      leftWidth: 381.5,
      gapWidth: 187
    })

    // Very wide sidebar (560px) leaves < 180px on left -> move tabs right of notch
    expect(computeTopBarNotchPlan(560, 910, notch, 1)).toEqual({
      mode: 'leading',
      leadingWidth: 268.5
    })

    // Split groups straddling notch edges
    expect(computeTopBarNotchPlan(0, 700, notch, 1)).toEqual({
      mode: 'trailing',
      trailingWidth: 58.5
    })
    expect(computeTopBarNotchPlan(700, 770, notch, 1)).toEqual({
      mode: 'leading',
      leadingWidth: 128.5
    })

    // Narrow right room keeps actions on left and reserves trailing gap
    expect(computeTopBarNotchPlan(260, 620, notch, 1)).toEqual({
      mode: 'trailing',
      trailingWidth: 238.5
    })

    // Wholly covered strip reserves full width
    expect(computeTopBarNotchPlan(650, 150, notch, 1)).toEqual({
      mode: 'covered',
      gapWidth: 150
    })

    // Zoom factor scales window DIP notch into CSS px
    expect(computeTopBarNotchPlan(0, 735, notch, 2)).toEqual({
      mode: 'split-left-tabs',
      leftWidth: 320.75,
      gapWidth: 93.5
    })
  })
})

import type { Rgba } from './rgba-contrast'
import { isPaintableThemeColorValue } from '../theme/theme-color-value-policy'

/** sRGB channels 0-255 and alpha 0-1, or null when the value is not a CSS color or would paint
 *  differently per element (system colors, currentcolor, light-dark()). */
export type ColorProbe = (value: string) => Rgba | null

let probeContext: OffscreenCanvasRenderingContext2D | null | undefined

/** Resolves a color through the browser's own parser by painting one pixel. */
export const browserColorProbe: ColorProbe = (value) => {
  // Why before the canvas: it resolves system colors in the light scheme only, so a dark document
  // would paint something else than what was checked.
  if (!isPaintableThemeColorValue(value)) {
    return null
  }
  return probeComputedColor(value)
}

/** For Topo's own computed CSS, including relative colors. Validate plugin colors with browserColorProbe. */
export const probeComputedColor: ColorProbe = (value) => {
  if (typeof CSS === 'undefined' || !CSS.supports('color', value)) {
    return null
  }
  probeContext ??=
    typeof OffscreenCanvas === 'undefined'
      ? null
      : new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })
  if (!probeContext) {
    return null
  }
  const context = probeContext
  // Why two seeds: fillStyle silently keeps its old value for values it rejects (e.g. `inherit`).
  const paint = (seed: string): number[] => {
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = seed
    context.fillStyle = value
    context.fillRect(0, 0, 1, 1)
    return [...context.getImageData(0, 0, 1, 1).data]
  }
  const first = paint('#000000')
  const second = paint('#ffffff')
  if (first.some((channel, index) => channel !== second[index])) {
    return null
  }
  const [r = 0, g = 0, b = 0, a = 0] = first
  return [r, g, b, a / 255]
}

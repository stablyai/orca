import { expect, it } from 'vitest'
import { isTrackpadPinch } from './browser-pinch-zoom'

// deltaY and wheelDeltaY as the page receives them; both shrink and grow with the stored zoom.
it.each([
  ['at 100% zoom', -14.7, 120],
  ['zooming out', 2.7, -120],
  ['at 25% zoom', -60.8, 480],
  ['at 500% zoom', -3.1, 24]
])('takes a pinch %s', (_name, deltaY, wheelDeltaY) => {
  expect(isTrackpadPinch({ ctrlKey: true, deltaY, wheelDeltaY })).toBe(true)
})

it.each([
  ['a macOS mouse', -4, 12],
  ['a Windows or Linux mouse', -120, 120],
  ['a mouse at 25% zoom', -400, 480],
  ['a mouse at 500% zoom', -20, 24]
])('leaves Ctrl+wheel from %s alone', (_name, deltaY, wheelDeltaY) => {
  expect(isTrackpadPinch({ ctrlKey: true, deltaY, wheelDeltaY })).toBe(false)
})

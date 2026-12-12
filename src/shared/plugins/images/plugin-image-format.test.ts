import { expect, it } from 'vitest'
import { readPluginImageHeader } from './plugin-image-format'

it('reads a JPEG frame header behind 0xFF fill bytes before its markers', () => {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]
  // SOF0 of a 48×32 single-component frame.
  const sof0 = [0xff, 0xc0, 0x00, 0x0b, 8, 0x00, 0x20, 0x00, 0x30, 1, 1, 0x11, 0]
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, ...app0, 0xff, 0xff, ...sof0, 0xff, 0xd9])

  expect(readPluginImageHeader(jpeg)).toEqual({ format: 'jpeg', width: 48, height: 32 })
})

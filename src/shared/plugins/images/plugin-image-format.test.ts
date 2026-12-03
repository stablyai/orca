import { describe, expect, it } from 'vitest'
import { readPluginImageHeader } from './plugin-image-format'

const SOI = [0xff, 0xd8]
const APP0 = [0xff, 0xe0, 0x00, 0x10, ...Array.from({ length: 14 }, () => 0)]
// SOF0, 17 bytes: 8-bit precision, 32 px high, 48 px wide, 3 components.
const SOF0 = [
  0xff,
  0xc0,
  0x00,
  0x11,
  0x08,
  0x00,
  0x20,
  0x00,
  0x30,
  0x03,
  ...Array.from({ length: 9 }, () => 0)
]

// A parser at a trust boundary: it judges untrusted image bytes before any decoder runs.
describe('readPluginImageHeader', () => {
  it('reads a JPEG frame size past fill bytes before a marker, and nothing else there', () => {
    const plain = readPluginImageHeader(new Uint8Array([...SOI, ...APP0, ...SOF0]))
    const filled = readPluginImageHeader(new Uint8Array([...SOI, ...APP0, 0xff, 0xff, ...SOF0]))
    const broken = readPluginImageHeader(new Uint8Array([...SOI, ...APP0, 0x00, 0xff, ...SOF0]))

    expect(plain).toEqual({ format: 'jpeg', width: 48, height: 32 })
    expect(filled).toEqual(plain)
    expect(broken).toBe('JPEG markers are malformed')
  })
})

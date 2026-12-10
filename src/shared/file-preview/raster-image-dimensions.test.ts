import { describe, expect, it } from 'vitest'
import { readRasterImageDimensions } from './raster-image-dimensions'

function pngHeader(width: number, height: number): Buffer {
  const png = Buffer.alloc(24)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png)
  png.writeUInt32BE(13, 8)
  png.write('IHDR', 12, 'ascii')
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  return png
}

function bmpHeader(width: number, height: number): Buffer {
  const bmp = Buffer.alloc(26)
  bmp.write('BM', 0, 'ascii')
  bmp.writeUInt32LE(40, 14)
  bmp.writeInt32LE(width, 18)
  bmp.writeInt32LE(height, 22)
  return bmp
}

/** SOI, then `metadataBytes` of APP2 padding (plus `extraSegments` empty ones), then SOF0. */
function jpegWithMetadata(
  metadataBytes: number,
  width: number,
  height: number,
  extraSegments = 0
): Buffer {
  const parts = [Buffer.from([0xff, 0xd8])]
  for (let written = 0; written < metadataBytes;) {
    // A JPEG segment length field is 16 bits, so real files chain many segments to carry a profile.
    const size = Math.min(65_533, metadataBytes - written)
    const header = Buffer.alloc(4)
    header.writeUInt16BE(0xffe2)
    header.writeUInt16BE(size + 2, 2)
    parts.push(header, Buffer.alloc(size))
    written += size
  }
  for (let index = 0; index < extraSegments; index += 1) {
    const empty = Buffer.alloc(4)
    empty.writeUInt16BE(0xffe2)
    empty.writeUInt16BE(2, 2)
    parts.push(empty)
  }
  const sof = Buffer.alloc(11)
  sof.writeUInt16BE(0xffc0)
  sof.writeUInt16BE(8, 2)
  sof[4] = 8
  sof.writeUInt16BE(height, 5)
  sof.writeUInt16BE(width, 7)
  parts.push(sof)
  return Buffer.concat(parts)
}

function icoWithPayload(payload: Buffer, width = 1, height = 1): Buffer {
  const header = Buffer.alloc(22)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(1, 4)
  header[6] = width === 256 ? 0 : width
  header[7] = height === 256 ? 0 : height
  header.writeUInt32LE(payload.byteLength, 14)
  header.writeUInt32LE(header.byteLength, 18)
  return Buffer.concat([header, payload])
}

describe('readRasterImageDimensions', () => {
  it('reads BMP dimensions including top-down images', () => {
    expect(readRasterImageDimensions(bmpHeader(640, -480))).toEqual({
      width: 640,
      height: 480
    })
  })

  it('uses embedded ICO image dimensions instead of forgeable directory values', () => {
    expect(readRasterImageDimensions(icoWithPayload(pngHeader(40_000, 2)))).toEqual({
      width: 40_000,
      height: 2
    })
  })

  it('halves a DIB-encoded ICO image height, which counts the AND mask too', () => {
    const dib = Buffer.alloc(40)
    dib.writeUInt32LE(40, 0)
    dib.writeInt32LE(32, 4)
    dib.writeInt32LE(64, 8)
    expect(readRasterImageDimensions(icoWithPayload(dib, 32, 32))).toEqual({
      width: 32,
      height: 32
    })

    const core = Buffer.alloc(16)
    core.writeUInt32LE(12, 0)
    core.writeUInt16LE(16, 4)
    core.writeUInt16LE(32, 6)
    expect(readRasterImageDimensions(icoWithPayload(core, 16, 16))).toEqual({
      width: 16,
      height: 16
    })
  })

  it('keeps a standalone BMP height as written, where no AND mask is counted', () => {
    expect(readRasterImageDimensions(bmpHeader(32, 64))).toEqual({ width: 32, height: 64 })
  })

  it('reads a Uint8Array view without depending on its backing-buffer offset', () => {
    const wrapped = Buffer.concat([Buffer.from('prefix'), pngHeader(320, 240), Buffer.from('tail')])
    const view = wrapped.subarray(6, 30)

    expect(readRasterImageDimensions(view)).toEqual({ width: 320, height: 240 })
  })

  it('reads a JPEG whose frame header sits behind large chained metadata', () => {
    // Real ICC/MPF profiles span chained 64KiB segments before SOF; these valid images must still yield dimensions.
    expect(readRasterImageDimensions(jpegWithMetadata(1_400 * 1024, 4_000, 3_000))).toEqual({
      width: 4_000,
      height: 3_000
    })
    expect(readRasterImageDimensions(jpegWithMetadata(0, 640, 480, 6_000))).toEqual({
      width: 640,
      height: 480
    })
  })

  it.each(['c00011081770177003011100021100031100', 'c0001108000c001003011100021100031100'])(
    'reads the real JPEG frame after stray bytes: %s',
    (strayHex) => {
      const jpeg = jpegWithMetadata(0, 640, 480)
      const prefixed = Buffer.concat([
        jpeg.subarray(0, 2),
        Buffer.from(strayHex, 'hex'),
        jpeg.subarray(2)
      ])

      expect(readRasterImageDimensions(prefixed)).toEqual({ width: 640, height: 480 })
    }
  )
})

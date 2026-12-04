import { describe, expect, it } from 'vitest'
import {
  heicImageProperties,
  isoMediaBoxesComplete,
  tiffHasSeveralPages
} from './agent-image-container-structure'

function box(type: string, payload: Uint8Array = new Uint8Array(), declared?: number): Uint8Array {
  const out = new Uint8Array(8 + payload.length)
  new DataView(out.buffer).setUint32(0, declared ?? out.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(payload, 8)
  return out
}

function join(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

function words(...values: [number, 2 | 4][]): Uint8Array {
  const out = new Uint8Array(values.reduce((total, [, size]) => total + size, 0))
  const view = new DataView(out.buffer)
  let at = 0
  for (const [value, size] of values) {
    if (size === 2) {
      view.setUint16(at, value)
    } else {
      view.setUint32(at, value)
    }
    at += size
  }
  return out
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

function heic(colourPrimaries: number, width = 4032, height = 3024): Uint8Array {
  const ispe = box('ispe', words([0, 4], [width, 4], [height, 4]))
  const colr = box('colr', join(new TextEncoder().encode('nclx'), words([colourPrimaries, 2])))
  const meta = box('meta', join(words([0, 4]), box('iprp', box('ipco', join(ispe, colr)))))
  return join(
    box('ftyp', new TextEncoder().encode('heicmif1')),
    meta,
    box('mdat', new Uint8Array(64))
  )
}

describe('agent image container structure', () => {
  it('reads the size and Display P3 colour of a HEIC, and refuses a truncated one', () => {
    expect(heicImageProperties(view(heic(12)))).toEqual({ pixels: 4032 * 3024, displayP3: true })
    expect(heicImageProperties(view(heic(1)))?.displayP3).toBe(false)
    const whole = heic(12)
    expect(isoMediaBoxesComplete(view(whole))).toBe(true)
    expect(isoMediaBoxesComplete(view(whole.subarray(0, -20)))).toBe(false)
  })

  it('tells a multi-page TIFF from a single page', () => {
    // Big-endian header, first directory at 8 with one 12-byte entry, then the next directory's offset.
    const tiff = (next: number) =>
      join(
        new TextEncoder().encode('MM'),
        words([42, 2], [8, 4], [1, 2]),
        new Uint8Array(12),
        words([next, 4])
      )
    expect(tiffHasSeveralPages(view(tiff(0)))).toBe(false)
    expect(tiffHasSeveralPages(view(tiff(26)))).toBe(true)
  })
})

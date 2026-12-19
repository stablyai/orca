import { describe, expect, it } from 'vitest'
import { iterateBoxes, locateMoovBox } from './mp4-boxes'
import { parseMp4Movie, planMp4Segments } from './mp4-movie-parser'
import { buildFmp4InitSegment, buildFmp4MediaSegment, segmentByteSpans } from './mp4-fmp4-muxer'

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((sum, p) => sum + p.byteLength, 0)
  const out = new Uint8Array(8 + len)
  new DataView(out.buffer).setUint32(0, out.byteLength, false)
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i)
  }
  let off = 8
  for (const p of parts) {
    out.set(p, off)
    off += p.byteLength
  }
  return out
}

function fullBox(type: string, version: number, flags: number, body: Uint8Array): Uint8Array {
  return box(
    type,
    new Uint8Array([version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]),
    body
  )
}

function u32s(...values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 4)
  const v = new DataView(out.buffer)
  values.forEach((val, idx) => v.setUint32(idx * 4, val >>> 0, false))
  return out
}

function buildMinimalMp4(): Uint8Array {
  const mdatPayload = new Uint8Array(500)
  for (let i = 0; i < mdatPayload.length; i += 1) {
    mdatPayload[i] = (i * 7) & 0xff
  }
  const ftyp = box(
    'ftyp',
    new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d])
  )
  const mdat = box('mdat', mdatPayload)
  const mvhd = new Uint8Array(96)
  new DataView(mvhd.buffer).setUint32(8, 1000, false)
  new DataView(mvhd.buffer).setUint32(12, 1000, false)
  const tkhd = new Uint8Array(80)
  new DataView(tkhd.buffer).setUint32(8, 1, false)
  new DataView(tkhd.buffer).setUint32(36, 0x00010000, false)
  new DataView(tkhd.buffer).setUint32(52, 0x00010000, false)
  new DataView(tkhd.buffer).setUint32(68, 0x40000000, false)
  const mdhd = new Uint8Array(20)
  new DataView(mdhd.buffer).setUint32(8, 30000, false)
  new DataView(mdhd.buffer).setUint32(12, 6000, false)
  const hdlr = new Uint8Array(20)
  hdlr.set([0x76, 0x69, 0x64, 0x65], 4)
  const avcC = box('avcC', new Uint8Array([1, 0x64, 0x00, 0x1f]))
  const avc1 = new Uint8Array(78 + avcC.byteLength)
  new DataView(avc1.buffer).setUint16(6, 1, false)
  avc1.set(avcC, 78)
  const moov = box(
    'moov',
    fullBox('mvhd', 0, 0, mvhd),
    box(
      'trak',
      fullBox('tkhd', 0, 3, tkhd),
      box(
        'mdia',
        fullBox('mdhd', 0, 0, mdhd),
        fullBox('hdlr', 0, 0, hdlr),
        box(
          'minf',
          box(
            'stbl',
            fullBox('stsd', 0, 0, new Uint8Array([...u32s(1), ...box('avc1', avc1)])),
            fullBox('stts', 0, 0, u32s(1, 3, 2000)),
            fullBox('stsc', 0, 0, u32s(1, 1, 3, 1)),
            fullBox('stsz', 0, 0, u32s(0, 3, 100, 120, 80)),
            fullBox('stco', 0, 0, u32s(1, ftyp.byteLength + 8)),
            fullBox('stss', 0, 0, u32s(1, 1))
          )
        )
      )
    )
  )
  const out = new Uint8Array(ftyp.byteLength + mdat.byteLength + moov.byteLength)
  out.set(ftyp, 0)
  out.set(mdat, ftyp.byteLength)
  out.set(moov, ftyp.byteLength + mdat.byteLength)
  return out
}

describe('mp4-fmp4-muxer', () => {
  it('produces valid MSE ftyp+moov init segment and moof+mdat media segment with exact trun data_offset', async () => {
    const file = buildMinimalMp4()
    const moov = await locateMoovBox(
      async (o, l) => file.subarray(o, o + l),
      file.byteLength,
      new AbortController().signal
    )
    const movie = parseMp4Movie(moov!, file.byteLength)!
    const segments = planMp4Segments(movie)

    const init = buildFmp4InitSegment(movie)
    const initBoxes = iterateBoxes(init, 0, init.byteLength)
    expect(initBoxes.map((b) => b.type)).toEqual(['ftyp', 'moov'])
    const moovChildren = iterateBoxes(init, initBoxes[1]!.dataStart, initBoxes[1]!.end)
    expect(moovChildren.map((b) => b.type)).toEqual(['mvhd', 'trak', 'mvex'])

    const spans = segmentByteSpans(movie, segments[0]!)
    expect(spans).toEqual([{ offset: 28, length: 300 }])

    const media = buildFmp4MediaSegment(movie, segments[0]!, 1, (o, l) => file.subarray(o, o + l))
    const mediaBoxes = iterateBoxes(media, 0, media.byteLength)
    expect(mediaBoxes.map((b) => b.type)).toEqual(['moof', 'mdat'])
    const moof = mediaBoxes[0]!
    const mdat = mediaBoxes[1]!
    expect(mdat.size).toBe(8 + 300)

    const moofChildren = iterateBoxes(media, moof.dataStart, moof.end)
    const traf = moofChildren.find((b) => b.type === 'traf')!
    const trun = iterateBoxes(media, traf.dataStart, traf.end).find((b) => b.type === 'trun')!
    const trunView = new DataView(
      media.buffer,
      media.byteOffset + trun.dataStart,
      trun.end - trun.dataStart
    )
    expect(trunView.getUint32(4, false)).toBe(3)
    expect(trunView.getInt32(8, false)).toBe(moof.size + 8)
    expect(media.subarray(mdat.dataStart, mdat.end)).toEqual(file.subarray(28, 328))
  })
})

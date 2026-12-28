import { describe, expect, it } from 'vitest'
import { iterateBoxes, locateMoovBox } from './mp4-boxes'
import { parseMp4Movie, planMp4Segments } from './mp4-movie-parser'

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

function buildSyntheticMov(options: {
  moovAtEnd: boolean
  useCo64?: boolean
  qtAudioV1?: boolean
  withBFrames?: boolean
  /** Video stts delta per sample; defaults to 15000 (0.5 s). */
  sampleDuration?: number
  /** Per-sample ctts offsets of the B-frame track; defaults to [1000, 1000, 0, 0]. */
  cttsOffsets?: number[]
  /** B-frame elst media_time; defaults to the first sample's 1000 composition offset. */
  elstMediaTime?: number
  rotated90?: boolean
}): Uint8Array {
  const mdatPayload = new Uint8Array(1200)
  for (let i = 0; i < mdatPayload.length; i += 1) {
    mdatPayload[i] = i & 0xff
  }
  const ftypBody = new Uint8Array(12)
  ftypBody.set([0x71, 0x74, 0x20, 0x20], 0)
  const ftyp = box('ftyp', ftypBody)
  const mdat = box('mdat', mdatPayload)

  const mvhdBody = new Uint8Array(96)
  const mv = new DataView(mvhdBody.buffer)
  mv.setUint32(8, 1000, false)
  mv.setUint32(12, 2000, false)

  const tkhdV = new Uint8Array(80)
  const tv = new DataView(tkhdV.buffer)
  tv.setUint32(8, 1, false)
  if (options.rotated90) {
    tv.setInt32(40, 0x00010000, false)
    tv.setInt32(48, -0x00010000, false)
    tv.setUint32(68, 0x40000000, false)
  } else {
    tv.setUint32(36, 0x00010000, false)
    tv.setUint32(52, 0x00010000, false)
    tv.setUint32(68, 0x40000000, false)
  }
  tv.setUint32(72, 1280 << 16, false)
  tv.setUint32(76, 720 << 16, false)

  const mdhdV = new Uint8Array(20)
  new DataView(mdhdV.buffer).setUint32(8, 30000, false)
  new DataView(mdhdV.buffer).setUint32(12, 60000, false)
  const hdlrV = new Uint8Array(20)
  hdlrV.set([0x76, 0x69, 0x64, 0x65], 4)

  const avcC = box('avcC', new Uint8Array([1, 0x4d, 0x40, 0x1f, 0xff, 0xe1, 0, 0]))
  const avc1Body = new Uint8Array(78 + avcC.byteLength)
  new DataView(avc1Body.buffer).setUint16(6, 1, false)
  avc1Body.set(avcC, 78)
  const stsdV = fullBox('stsd', 0, 0, new Uint8Array([...u32s(1), ...box('avc1', avc1Body)]))

  const makeMoov = (mdatDataStart: number): Uint8Array => {
    const chunkOffsetsV = options.useCo64
      ? (() => {
          const b = new Uint8Array(12)
          const dv = new DataView(b.buffer)
          dv.setUint32(0, 1, false)
          dv.setUint32(8, mdatDataStart, false)
          return fullBox('co64', 0, 0, b)
        })()
      : fullBox('stco', 0, 0, u32s(1, mdatDataStart))

    const stblChildren = [
      stsdV,
      fullBox('stts', 0, 0, u32s(1, 4, options.sampleDuration ?? 15000)),
      fullBox('stsc', 0, 0, u32s(1, 1, 4, 1)),
      fullBox('stsz', 0, 0, u32s(100, 4)),
      chunkOffsetsV,
      fullBox('stss', 0, 0, u32s(2, 1, 3))
    ]
    if (options.withBFrames) {
      const offsets = options.cttsOffsets ?? [1000, 1000, 0, 0]
      const entries = offsets.flatMap((offset) => [1, offset])
      stblChildren.push(fullBox('ctts', 0, 0, u32s(offsets.length, ...entries)))
    }
    const elstV = options.withBFrames
      ? box('edts', fullBox('elst', 0, 0, u32s(1, 2000, options.elstMediaTime ?? 1000, 0x00010000)))
      : new Uint8Array(0)
    const trakV = box(
      'trak',
      fullBox('tkhd', 0, 3, tkhdV),
      elstV,
      box(
        'mdia',
        fullBox('mdhd', 0, 0, mdhdV),
        fullBox('hdlr', 0, 0, hdlrV),
        box('minf', box('stbl', ...stblChildren))
      )
    )

    const esdsPayload = new Uint8Array([
      0x03, 0x19, 0x00, 0x01, 0x00, 0x04, 0x11, 0x40, 0x15, 0x00, 0x00, 0x00, 0x00, 0x01, 0xf4,
      0x00, 0x00, 0x01, 0xf4, 0x00, 0x05, 0x02, 0x11, 0x90, 0x06, 0x01, 0x02
    ])
    const esds = fullBox('esds', 0, 0, esdsPayload)
    const audioChild = options.qtAudioV1 ? box('wave', esds) : esds
    const mp4aHeaderLen = options.qtAudioV1 ? 44 : 28
    const mp4aBody = new Uint8Array(mp4aHeaderLen + audioChild.byteLength)
    const av = new DataView(mp4aBody.buffer)
    av.setUint16(6, 1, false)
    av.setUint16(8, options.qtAudioV1 ? 1 : 0, false)
    av.setUint16(16, 2, false)
    av.setUint16(18, 16, false)
    av.setUint32(24, 48000 << 16, false)
    mp4aBody.set(audioChild, mp4aHeaderLen)
    const stsdA = fullBox('stsd', 0, 0, new Uint8Array([...u32s(1), ...box('mp4a', mp4aBody)]))

    const tkhdA = new Uint8Array(80)
    new DataView(tkhdA.buffer).setUint32(8, 2, false)
    const mdhdA = new Uint8Array(20)
    new DataView(mdhdA.buffer).setUint32(8, 48000, false)
    new DataView(mdhdA.buffer).setUint32(12, 96000, false)
    const hdlrA = new Uint8Array(20)
    hdlrA.set([0x73, 0x6f, 0x75, 0x6e], 4)
    const trakA = box(
      'trak',
      fullBox('tkhd', 0, 3, tkhdA),
      box(
        'mdia',
        fullBox('mdhd', 0, 0, mdhdA),
        fullBox('hdlr', 0, 0, hdlrA),
        box(
          'minf',
          box(
            'stbl',
            stsdA,
            fullBox('stts', 0, 0, u32s(1, 4, 24000)),
            fullBox('stsc', 0, 0, u32s(1, 1, 4, 1)),
            fullBox('stsz', 0, 0, u32s(50, 4)),
            fullBox('stco', 0, 0, u32s(1, mdatDataStart + 400))
          )
        )
      )
    )

    const hdlrTmcd = new Uint8Array(20)
    hdlrTmcd.set([0x74, 0x6d, 0x63, 0x64], 4)
    const trakTmcd = box('trak', box('mdia', fullBox('hdlr', 0, 0, hdlrTmcd)))
    return box('moov', fullBox('mvhd', 0, 0, mvhdBody), trakV, trakA, trakTmcd)
  }

  if (options.moovAtEnd) {
    const moov = makeMoov(ftyp.byteLength + 8)
    const out = new Uint8Array(ftyp.byteLength + mdat.byteLength + moov.byteLength)
    out.set(ftyp, 0)
    out.set(mdat, ftyp.byteLength)
    out.set(moov, ftyp.byteLength + mdat.byteLength)
    return out
  }
  const probeMoov = makeMoov(0)
  const moov = makeMoov(ftyp.byteLength + probeMoov.byteLength + 8)
  const out = new Uint8Array(ftyp.byteLength + moov.byteLength + mdat.byteLength)
  out.set(ftyp, 0)
  out.set(moov, ftyp.byteLength)
  out.set(mdat, ftyp.byteLength + moov.byteLength)
  return out
}

describe('mp4-movie-parser', () => {
  it('locates moov at EOF in minimal hops, parses co64/ctts/elst/QuickTime v1 mp4a, and preserves rotation', async () => {
    const mov = buildSyntheticMov({
      moovAtEnd: true,
      useCo64: true,
      qtAudioV1: true,
      withBFrames: true,
      rotated90: true
    })
    const moov = await locateMoovBox(
      async (off, len) => mov.subarray(off, off + len),
      mov.byteLength,
      new AbortController().signal
    )
    expect(moov).not.toBeNull()

    const movie = parseMp4Movie(moov!, mov.byteLength)
    expect(movie).not.toBeNull()
    expect(movie!.mimeCodec).toBe('video/mp4; codecs="avc1.4D401F, mp4a.40.2"')
    expect(Array.from(movie!.video!.sampleOffsets)).toEqual([28, 128, 228, 328])
    expect(movie!.durationSec).toBe(2)
    expect(movie!.video!.cttsSigned).toBe(true)
    expect(Array.from(movie!.video!.sampleCtts!)).toEqual([0, 0, -1000, -1000])
    expect(new DataView(movie!.video!.matrix.buffer).getInt32(4, false)).toBe(0x00010000)
    expect(new DataView(movie!.audio!.sampleEntry.buffer).getUint16(16, false)).toBe(0)

    const segments = planMp4Segments(movie!)
    expect(segments.length).toBeGreaterThanOrEqual(2)
    expect(segments[0]!.startsWithKeyframe).toBe(true)
    expect(segments[0]!.videoStart).toBe(0)
    expect(segments.at(-1)!.videoEnd).toBe(4)
    expect(segments.at(-1)!.audioEnd).toBe(4)
  })

  it('rejects non-MP4 data, HEIC images, truncated/overflow boxes, and out-of-bounds sample offsets', async () => {
    const signal = new AbortController().signal
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0, 0, 0, 0
    ])
    expect(
      await locateMoovBox(async (o, l) => png.subarray(o, o + l), png.byteLength, signal)
    ).toBeNull()

    const heic = box('ftyp', new Uint8Array([0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0]))
    const heicFile = new Uint8Array([...heic, ...box('moov', new Uint8Array(16))])
    expect(
      await locateMoovBox(async (o, l) => heicFile.subarray(o, o + l), heicFile.byteLength, signal)
    ).toBeNull()

    const undersized = new Uint8Array([
      0, 0, 0, 4, 0x6d, 0x6f, 0x6f, 0x76, 0, 0, 0, 8, 0x66, 0x72, 0x65, 0x65
    ])
    expect(iterateBoxes(undersized, 0, undersized.byteLength)).toEqual([])
    const truncated = new Uint8Array([0, 0, 0, 32, 0x6d, 0x6f, 0x6f, 0x76, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(iterateBoxes(truncated, 0, truncated.byteLength)).toEqual([])
    const overflow64 = new Uint8Array([
      0, 0, 0, 1, 0x6d, 0x6f, 0x6f, 0x76, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff
    ])
    expect(iterateBoxes(overflow64, 0, overflow64.byteLength)).toEqual([])

    const mov = buildSyntheticMov({ moovAtEnd: false })
    const moov = await locateMoovBox(async (o, l) => mov.subarray(o, o + l), mov.byteLength, signal)
    expect(parseMp4Movie(moov!, 100)).toBeNull()
  })

  it('refuses to stream a video whose edit list shifts a frame before 0', async () => {
    const parseMovie = async (mov: Uint8Array) => {
      const moov = await locateMoovBox(
        async (o, l) => mov.subarray(o, o + l),
        mov.byteLength,
        new AbortController().signal
      )
      return parseMp4Movie(moov!, mov.byteLength)
    }
    // Start trim: media_time skips past the first keyframe's composition offset.
    const trimmed = buildSyntheticMov({ moovAtEnd: false, withBFrames: true, elstMediaTime: 2000 })
    expect(await parseMovie(trimmed)).toBeNull()

    // Open GOP: the keyframe lands at 0 but the leading B-frame decoded after it lands at -1000.
    const openGop = buildSyntheticMov({
      moovAtEnd: false,
      withBFrames: true,
      sampleDuration: 1000,
      cttsOffsets: [2000, 0, 2000, 2000],
      elstMediaTime: 2000
    })
    expect(await parseMovie(openGop)).toBeNull()
  })
})

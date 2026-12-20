// ISO BMFF fragmented MP4 (fMP4) init + media segment builder for MSE / ManagedMediaSource.

import type { Mp4Movie, Mp4Segment, Mp4Track } from './mp4-movie-parser'

function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  let payloadBytes = 0
  for (const part of parts) {
    payloadBytes += part.byteLength
  }
  const out = new Uint8Array(8 + payloadBytes)
  new DataView(out.buffer).setUint32(0, out.byteLength, false)
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i)
  }
  let offset = 8
  for (const part of parts) {
    out.set(part, offset)
    offset += part.byteLength
  }
  return out
}

function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Uint8Array {
  return box(
    type,
    new Uint8Array([version & 0xff, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]),
    ...parts
  )
}

function writeU64(view: DataView, offset: number, value: number): void {
  const safe = Math.max(0, Math.floor(value))
  view.setUint32(offset, Math.floor(safe / 0x1_0000_0000), false)
  view.setUint32(offset + 4, safe >>> 0, false)
}

function buildFtyp(): Uint8Array {
  return box(
    'ftyp',
    new Uint8Array([
      0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x35, 0x6d,
      0x70, 0x34, 0x31
    ])
  )
}

function buildMvhd(movie: Mp4Movie): Uint8Array {
  const body = new Uint8Array(96)
  const view = new DataView(body.buffer)
  view.setUint32(8, movie.timescale, false)
  view.setUint32(16, 0x00010000, false)
  view.setUint16(20, 0x0100, false)
  view.setUint32(32, 0x00010000, false)
  view.setUint32(48, 0x00010000, false)
  view.setUint32(64, 0x40000000, false)
  view.setUint32(92, movie.tracks.reduce((max, t) => Math.max(max, t.id), 0) + 1, false)
  return fullBox('mvhd', 0, 0, body)
}

function buildTrak(track: Mp4Track): Uint8Array {
  const tkhdBody = new Uint8Array(80)
  const tkhdView = new DataView(tkhdBody.buffer)
  tkhdView.setUint32(8, track.id, false)
  if (track.kind === 'audio') {
    tkhdView.setUint16(32, 0x0100, false)
  }
  tkhdBody.set(track.matrix, 36)
  tkhdView.setUint32(72, track.widthFixed, false)
  tkhdView.setUint32(76, track.heightFixed, false)

  const mdhdBody = new Uint8Array(20)
  const mdhdView = new DataView(mdhdBody.buffer)
  mdhdView.setUint32(8, track.timescale, false)
  mdhdView.setUint16(16, 0x55c4, false)

  const hdlrBody = new Uint8Array(21)
  const code = track.kind === 'video' ? 'vide' : 'soun'
  for (let i = 0; i < 4; i += 1) {
    hdlrBody[4 + i] = code.charCodeAt(i)
  }

  const dinf = box(
    'dinf',
    fullBox('dref', 0, 0, new Uint8Array([0, 0, 0, 1]), fullBox('url ', 0, 1))
  )
  const sampleEntry = track.sampleEntry.slice()
  if (sampleEntry.byteLength >= 16) {
    new DataView(sampleEntry.buffer).setUint16(14, 1, false)
  }
  const stsd = fullBox('stsd', 0, 0, new Uint8Array([0, 0, 0, 1]), sampleEntry)
  const zero4 = new Uint8Array(4)
  const stbl = box(
    'stbl',
    stsd,
    fullBox('stts', 0, 0, zero4),
    fullBox('stsc', 0, 0, zero4),
    fullBox('stsz', 0, 0, new Uint8Array(8)),
    fullBox('stco', 0, 0, zero4)
  )
  const mediaHeader =
    track.kind === 'video'
      ? fullBox('vmhd', 0, 1, new Uint8Array(8))
      : fullBox('smhd', 0, 0, new Uint8Array(4))
  const edts =
    track.kind === 'audio' && track.editMediaTime > 0 ? [buildAudioEdts(track.editMediaTime)] : []
  return box(
    'trak',
    fullBox('tkhd', 0, 3, tkhdBody),
    ...edts,
    box(
      'mdia',
      fullBox('mdhd', 0, 0, mdhdBody),
      fullBox('hdlr', 0, 0, hdlrBody),
      box('minf', mediaHeader, dinf, stbl)
    )
  )
}

function buildAudioEdts(editMediaTime: number): Uint8Array {
  const elst = new Uint8Array(16)
  const ev = new DataView(elst.buffer)
  ev.setUint32(0, 1, false)
  ev.setInt32(8, editMediaTime, false)
  ev.setUint32(12, 0x00010000, false)
  return box('edts', fullBox('elst', 0, 0, elst))
}

function buildMvex(movie: Mp4Movie): Uint8Array {
  const mehdBody = new Uint8Array(8)
  writeU64(new DataView(mehdBody.buffer), 0, movie.duration)
  const trexes = movie.tracks.map((track) => {
    const body = new Uint8Array(20)
    const view = new DataView(body.buffer)
    view.setUint32(0, track.id, false)
    view.setUint32(4, 1, false)
    return fullBox('trex', 0, 0, body)
  })
  return box('mvex', fullBox('mehd', 1, 0, mehdBody), ...trexes)
}

/** Builds a W3C MSE / Apple ManagedMediaSource compliant fMP4 initialization segment (ftyp + moov). */
export function buildFmp4InitSegment(movie: Mp4Movie): Uint8Array<ArrayBuffer> {
  const ftyp = buildFtyp()
  const moov = box('moov', buildMvhd(movie), ...movie.tracks.map(buildTrak), buildMvex(movie))
  const out = new Uint8Array(ftyp.byteLength + moov.byteLength)
  out.set(ftyp, 0)
  out.set(moov, ftyp.byteLength)
  return out
}

export type SegmentByteSpan = { offset: number; length: number }

/** Computes coalesced byte spans needed from the source file to build one fMP4 segment. */
export function segmentByteSpans(
  movie: Mp4Movie,
  segment: Mp4Segment,
  mergeGapBytes = 64 * 1024
): SegmentByteSpan[] {
  const raw: { start: number; end: number }[] = []
  let ordered = true
  const addTrack = (track: Mp4Track | null, startIdx: number, endIdx: number): void => {
    if (!track || endIdx <= startIdx) {
      return
    }
    for (let i = startIdx; i < endIdx; i += 1) {
      const size = track.sampleSizes[i]!
      if (size > 0) {
        const start = track.sampleOffsets[i]!
        const last = raw.at(-1)
        if (last && start >= last.start && start <= last.end + mergeGapBytes) {
          last.end = Math.max(last.end, start + size)
        } else {
          if (last && start < last.start) {
            ordered = false
          }
          raw.push({ start, end: start + size })
        }
      }
    }
  }
  addTrack(movie.video, segment.videoStart, segment.videoEnd)
  addTrack(movie.audio, segment.audioStart, segment.audioEnd)
  if (raw.length === 0) {
    return []
  }
  if (!ordered) {
    raw.sort((a, b) => a.start - b.start)
  }
  const merged: SegmentByteSpan[] = []
  let curStart = raw[0]!.start
  let curEnd = raw[0]!.end
  for (let i = 1; i < raw.length; i += 1) {
    const item = raw[i]!
    if (item.start <= curEnd + mergeGapBytes) {
      curEnd = Math.max(curEnd, item.end)
    } else {
      merged.push({ offset: curStart, length: curEnd - curStart })
      curStart = item.start
      curEnd = item.end
    }
  }
  merged.push({ offset: curStart, length: curEnd - curStart })
  return merged
}

type TrackFragment = { track: Mp4Track; startIdx: number; endIdx: number; payloadBytes: number }

/** First index in sorted `arr` whose value >= `target` (O(log K), zero allocations). */
function lowerBound(arr: Uint32Array, target: number): number {
  let lo = 0
  let hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid]! < target) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}

function trafByteLength({ track, startIdx, endIdx }: TrackFragment): number {
  const fieldsPerSample = 2 + (track.kind === 'video' ? 1 : 0) + (track.sampleCtts !== null ? 1 : 0)
  // traf header(8) + tfhd(16) + tfdt v1(20) + trun(12 + 8 + count * fieldsPerSample * 4)
  return 64 + (endIdx - startIdx) * fieldsPerSample * 4
}

function buildTraf(fragment: TrackFragment, dataOffset: number): Uint8Array {
  const { track, startIdx, endIdx } = fragment
  const count = endIdx - startIdx

  const tfhdBody = new Uint8Array(4)
  new DataView(tfhdBody.buffer).setUint32(0, track.id, false)
  const tfdtBody = new Uint8Array(8)
  writeU64(new DataView(tfdtBody.buffer), 0, track.sampleDts[startIdx]!)

  const hasFlags = track.kind === 'video'
  const hasCtts = track.sampleCtts !== null
  const trunFlags = 0x01 | 0x100 | 0x200 | (hasFlags ? 0x400 : 0) | (hasCtts ? 0x800 : 0)
  const fieldsPerSample = 2 + (hasFlags ? 1 : 0) + (hasCtts ? 1 : 0)
  const trunBody = new Uint8Array(8 + count * fieldsPerSample * 4)
  const view = new DataView(trunBody.buffer)
  view.setUint32(0, count, false)
  view.setInt32(4, dataOffset, false)
  let kfCursor = hasFlags && track.keyframes.length > 0 ? lowerBound(track.keyframes, startIdx) : 0
  let pos = 8
  for (let i = startIdx; i < endIdx; i += 1) {
    view.setUint32(pos, track.sampleDurations[i]!, false)
    pos += 4
    view.setUint32(pos, track.sampleSizes[i]!, false)
    pos += 4
    if (hasFlags) {
      let isSync = track.keyframes.length === 0
      if (!isSync) {
        while (kfCursor < track.keyframes.length && track.keyframes[kfCursor]! < i) {
          kfCursor += 1
        }
        isSync = kfCursor < track.keyframes.length && track.keyframes[kfCursor] === i
      }
      view.setUint32(pos, isSync ? 0x02000000 : 0x01010000, false)
      pos += 4
    }
    if (hasCtts) {
      const ctts = track.sampleCtts![i]!
      view.setInt32(pos, ctts, false)
      pos += 4
    }
  }
  return box(
    'traf',
    fullBox('tfhd', 0, 0x020000, tfhdBody),
    fullBox('tfdt', 1, 0, tfdtBody),
    fullBox('trun', track.cttsSigned ? 1 : 0, trunFlags, trunBody)
  )
}

/** Builds one fMP4 media segment (moof + mdat) from a slice resolver over fetched segment bytes. */
export function buildFmp4MediaSegment(
  movie: Mp4Movie,
  segment: Mp4Segment,
  sequenceNumber: number,
  sliceBytes: (offset: number, length: number) => Uint8Array
): Uint8Array<ArrayBuffer> {
  const fragments: TrackFragment[] = []
  const addFragment = (track: Mp4Track | null, startIdx: number, endIdx: number): void => {
    if (!track || endIdx <= startIdx) {
      return
    }
    let payloadBytes = 0
    for (let i = startIdx; i < endIdx; i += 1) {
      payloadBytes += track.sampleSizes[i]!
    }
    fragments.push({ track, startIdx, endIdx, payloadBytes })
  }
  addFragment(movie.video, segment.videoStart, segment.videoEnd)
  addFragment(movie.audio, segment.audioStart, segment.audioEnd)

  const mfhdBody = new Uint8Array(4)
  new DataView(mfhdBody.buffer).setUint32(0, sequenceNumber, false)
  const mfhd = fullBox('mfhd', 0, 0, mfhdBody)

  // Compute exact moof byte size arithmetically so moof is constructed once.
  const moofSize = 8 + mfhd.byteLength + fragments.reduce((sum, f) => sum + trafByteLength(f), 0)
  const totalMdatPayload = fragments.reduce((sum, f) => sum + f.payloadBytes, 0)
  if (moofSize + 8 + totalMdatPayload > 0x7fffffff) {
    throw new Error('Media segment exceeds 32-bit MP4 offset limit.')
  }
  let mdatCursor = moofSize + 8
  const moof = box(
    'moof',
    mfhd,
    ...fragments.map((f) => {
      const traf = buildTraf(f, mdatCursor)
      mdatCursor += f.payloadBytes
      return traf
    })
  )
  const out = new Uint8Array(moof.byteLength + 8 + totalMdatPayload)
  out.set(moof, 0)
  new DataView(out.buffer).setUint32(moof.byteLength, 8 + totalMdatPayload, false)
  out.set([0x6d, 0x64, 0x61, 0x74], moof.byteLength + 4)
  let writeAt = moof.byteLength + 8
  for (const f of fragments) {
    for (let i = f.startIdx; i < f.endIdx; i += 1) {
      const size = f.track.sampleSizes[i]!
      if (size > 0) {
        out.set(sliceBytes(f.track.sampleOffsets[i]!, size), writeAt)
        writeAt += size
      }
    }
  }
  return out
}

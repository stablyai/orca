// Movie-level ISO BMFF / QuickTime parser and keyframe-indexed segment planner.

import { ascii4, findBox, iterateBoxes, readU64Safe, type Mp4BoxSlice } from './mp4-boxes'
import { parseAudioSampleEntry, parseEditList, parseVideoSampleEntry } from './mp4-sample-entries'
import { parseTrackSampleTable } from './mp4-sample-tables'

const FIRST_SEGMENT_MAX_BYTES = 384 * 1024
const FIRST_SEGMENT_MIN_DURATION_SEC = 0.25
const SEGMENT_MAX_BYTES = 1024 * 1024
const SEGMENT_MAX_DURATION_SEC = 2.5

type Mp4TrackKind = 'video' | 'audio'

export type Mp4Track = {
  id: number
  kind: Mp4TrackKind
  timescale: number
  duration: number
  codec: string
  /** Original 36-byte tkhd transformation matrix (preserves iPhone portrait rotation). */
  matrix: Uint8Array
  widthFixed: number
  heightFixed: number
  sampleEntry: Uint8Array
  sampleCount: number
  sampleOffsets: Float64Array
  sampleSizes: Uint32Array
  sampleDurations: Uint32Array
  sampleCtts: Int32Array | null
  cttsSigned: boolean
  sampleDts: Float64Array
  keyframes: Uint32Array
  editShift: number
  editMediaTime: number
}

export type Mp4Movie = {
  timescale: number
  duration: number
  durationSec: number
  mimeCodec: string
  video: Mp4Track | null
  audio: Mp4Track | null
  tracks: readonly Mp4Track[]
}

export type Mp4Segment = {
  index: number
  /** Segment index of the IDR keyframe that starts this segment's GOP (used when seeking). */
  keyframeSegmentIndex: number
  startsWithKeyframe: boolean
  startSec: number
  endSec: number
  videoStart: number
  videoEnd: number
  audioStart: number
  audioEnd: number
}

/** Timescale and duration, at the same places in `mvhd` and `mdhd`; null when cut off or unusable. */
function readTimeHeader(
  bytes: Uint8Array,
  view: DataView,
  header: Mp4BoxSlice
): { timescale: number; duration: number } | null {
  const isLong = bytes[header.dataStart] === 1
  if (header.end - header.dataStart < (isLong ? 32 : 24)) {
    return null
  }
  const timescale = view.getUint32(header.dataStart + (isLong ? 20 : 12), false)
  const duration = isLong
    ? readU64Safe(view, header.dataStart + 24)
    : view.getUint32(header.dataStart + 16, false)
  return timescale && duration !== null ? { timescale, duration } : null
}

function readTrackHeader(
  bytes: Uint8Array,
  view: DataView,
  tkhd: Mp4BoxSlice
): Pick<Mp4Track, 'id' | 'matrix' | 'widthFixed' | 'heightFixed'> | null {
  const isLong = bytes[tkhd.dataStart] === 1
  if (tkhd.end - tkhd.dataStart < (isLong ? 96 : 84)) {
    return null
  }
  const matrixStart = tkhd.dataStart + (isLong ? 52 : 40)
  return {
    id: view.getUint32(tkhd.dataStart + (isLong ? 20 : 12), false),
    matrix: bytes.slice(matrixStart, matrixStart + 36),
    widthFixed: view.getUint32(matrixStart + 36, false),
    heightFixed: view.getUint32(matrixStart + 40, false)
  }
}

function parseTrack(
  bytes: Uint8Array,
  trak: Mp4BoxSlice,
  movieTimescale: number,
  fileSize: number
): Mp4Track | 'skip' | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const mdia = findBox(bytes, trak.dataStart, trak.end, 'mdia')
  const hdlr = mdia ? findBox(bytes, mdia.dataStart, mdia.end, 'hdlr') : null
  if (!mdia || !hdlr || hdlr.end - hdlr.dataStart < 12) {
    return null
  }
  const handler = ascii4(bytes, hdlr.dataStart + 8)
  if (handler !== 'vide' && handler !== 'soun') {
    return 'skip'
  }
  const kind: Mp4TrackKind = handler === 'vide' ? 'video' : 'audio'
  const tkhd = findBox(bytes, trak.dataStart, trak.end, 'tkhd')
  const mdhd = findBox(bytes, mdia.dataStart, mdia.end, 'mdhd')
  const minf = findBox(bytes, mdia.dataStart, mdia.end, 'minf')
  const stbl = minf ? findBox(bytes, minf.dataStart, minf.end, 'stbl') : null
  if (!tkhd || !mdhd || !stbl) {
    return null
  }
  const header = readTrackHeader(bytes, view, tkhd)
  if (!header) {
    return null
  }
  const time = readTimeHeader(bytes, view, mdhd)
  if (!time) {
    return null
  }
  const edit = parseEditList(bytes, trak, movieTimescale, time.timescale, time.duration, kind)
  const stsd = findBox(bytes, stbl.dataStart, stbl.end, 'stsd')
  if (!edit || !stsd || stsd.end - stsd.dataStart < 16) {
    return null
  }
  const entry0 =
    view.getUint32(stsd.dataStart + 4, false) >= 1
      ? iterateBoxes(bytes, stsd.dataStart + 8, stsd.end)[0]
      : undefined
  const parsedEntry = entry0
    ? kind === 'video'
      ? parseVideoSampleEntry(bytes, entry0)
      : parseAudioSampleEntry(bytes, entry0)
    : null
  const table = parsedEntry ? parseTrackSampleTable(bytes, view, stbl, kind, fileSize, edit) : null
  if (!parsedEntry || !table) {
    return null
  }
  return {
    id: header.id || (kind === 'video' ? 1 : 2),
    kind,
    ...time,
    codec: parsedEntry.codec,
    matrix: header.matrix,
    widthFixed: header.widthFixed,
    heightFixed: header.heightFixed,
    sampleEntry: parsedEntry.sampleEntry,
    ...table,
    ...edit
  }
}

/** Parses an unfragmented MP4/MOV moov box into track sample tables ready for fMP4 muxing. */
export function parseMp4Movie(moovBytes: Uint8Array, fileSize: number): Mp4Movie | null {
  const moov = iterateBoxes(moovBytes, 0, moovBytes.byteLength, true).find((b) => b.type === 'moov')
  if (!moov) {
    return null
  }
  const children = iterateBoxes(moovBytes, moov.dataStart, moov.end)
  if (
    children.length === 0 ||
    children.at(-1)!.end !== moov.end ||
    children.some((b) => b.type === 'mvex')
  ) {
    return null
  }
  const mvhd = children.find((b) => b.type === 'mvhd')
  if (!mvhd) {
    return null
  }
  const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength)
  const time = readTimeHeader(moovBytes, view, mvhd)
  if (!time || time.duration <= 0) {
    return null
  }
  const { timescale, duration } = time
  let video: Mp4Track | null = null
  let audio: Mp4Track | null = null
  for (const child of children) {
    const parsed =
      child.type === 'trak' ? parseTrack(moovBytes, child, timescale, fileSize) : 'skip'
    if (parsed === 'skip') {
      continue
    }
    if (parsed === null || (parsed.kind === 'video' ? video : audio)) {
      return null
    }
    if (parsed.kind === 'video') {
      video = parsed
    } else {
      audio = parsed
    }
  }
  const tracks = [video, audio].filter((t): t is Mp4Track => t !== null)
  if (tracks.length === 0) {
    return null
  }
  return {
    timescale,
    duration,
    durationSec: duration / timescale,
    mimeCodec: `${video ? 'video/mp4' : 'audio/mp4'}; codecs="${tracks.map((t) => t.codec).join(', ')}"`,
    video,
    audio,
    tracks
  }
}

function tickLessThan(aTick: number, aScale: number, bTick: number, bScale: number): boolean {
  return BigInt(Math.round(aTick)) * BigInt(bScale) < BigInt(Math.round(bTick)) * BigInt(aScale)
}

function trackEndSec(track: Mp4Track, end: number): number {
  return end < track.sampleCount
    ? track.sampleDts[end]! / track.timescale
    : (track.sampleDts[end - 1]! + track.sampleDurations[end - 1]!) / track.timescale
}

/**
 * Where the video segment starting at `start` ends, and where the audio played beside it ends.
 * The byte and duration budgets are soft: one sample always fits, so large 4K keyframes still stream.
 */
function videoSegmentEnd(
  { video, audio }: { video: Mp4Track; audio: Mp4Track | null },
  keyframes: ReadonlySet<number> | null,
  start: number,
  audioStart: number
): { videoEnd: number; audioEnd: number } {
  const isFirst = start === 0
  const maxBytes = isFirst ? FIRST_SEGMENT_MAX_BYTES : SEGMENT_MAX_BYTES
  const maxDurSec = isFirst ? FIRST_SEGMENT_MIN_DURATION_SEC : SEGMENT_MAX_DURATION_SEC
  const startSec = video.sampleDts[start]! / video.timescale
  let bytes = 0
  let audioEnd = audioStart
  let end = start
  while (end < video.sampleCount) {
    if (end > start && keyframes?.has(end)) {
      break
    }
    bytes += video.sampleSizes[end]!
    const sampleEndTick = video.sampleDts[end]! + video.sampleDurations[end]!
    let nextAudioEnd = audioEnd
    if (audio) {
      const cutTick = end + 1 < video.sampleCount ? video.sampleDts[end + 1]! : sampleEndTick
      while (
        nextAudioEnd < audio.sampleCount &&
        tickLessThan(audio.sampleDts[nextAudioEnd]!, audio.timescale, cutTick, video.timescale)
      ) {
        bytes += audio.sampleSizes[nextAudioEnd++]!
      }
    }
    const durSec = sampleEndTick / video.timescale - startSec
    if (end > start && (bytes > maxBytes || durSec > maxDurSec)) {
      break
    }
    audioEnd = nextAudioEnd
    end += 1
  }
  return { videoEnd: end, audioEnd }
}

function audioSegmentEnd(audio: Mp4Track, start: number, isFirst: boolean): number {
  const maxBytes = isFirst ? FIRST_SEGMENT_MAX_BYTES : SEGMENT_MAX_BYTES
  const maxDurSec = isFirst ? 1 : SEGMENT_MAX_DURATION_SEC
  const startSec = audio.sampleDts[start]! / audio.timescale
  let bytes = 0
  let end = start
  while (end < audio.sampleCount) {
    bytes += audio.sampleSizes[end]!
    const durSec =
      (audio.sampleDts[end]! + audio.sampleDurations[end]!) / audio.timescale - startSec
    if (end > start && (bytes > maxBytes || durSec > maxDurSec)) {
      break
    }
    end += 1
  }
  return end
}

/** Splits the movie into byte-bounded, keyframe-indexed segments for instant startup and seeking. */
export function planMp4Segments(movie: Mp4Movie): Mp4Segment[] {
  const { video, audio } = movie
  const segments: Mp4Segment[] = []
  let audioCursor = 0
  if (video) {
    if (video.keyframes.length > 0 && video.keyframes[0] !== 0) {
      return []
    }
    const keyframes = video.keyframes.length > 0 ? new Set(video.keyframes) : null
    let keyframeSegmentIndex = 0
    for (let videoStart = 0; videoStart < video.sampleCount;) {
      const index = segments.length
      const startsWithKeyframe = keyframes === null || keyframes.has(videoStart)
      if (startsWithKeyframe) {
        keyframeSegmentIndex = index
      }
      const ends = videoSegmentEnd({ video, audio }, keyframes, videoStart, audioCursor)
      segments.push({
        index,
        keyframeSegmentIndex,
        startsWithKeyframe,
        startSec: video.sampleDts[videoStart]! / video.timescale,
        endSec: trackEndSec(video, ends.videoEnd),
        videoStart,
        videoEnd: ends.videoEnd,
        audioStart: audioCursor,
        audioEnd: ends.audioEnd
      })
      audioCursor = ends.audioEnd
      videoStart = ends.videoEnd
    }
  }
  // Audio that goes on after the video, or a file with audio only.
  while (audio && audioCursor < audio.sampleCount) {
    const index = segments.length
    const audioEnd = audioSegmentEnd(audio, audioCursor, index === 0)
    segments.push({
      index,
      keyframeSegmentIndex: index,
      startsWithKeyframe: true,
      startSec: audio.sampleDts[audioCursor]! / audio.timescale,
      endSec: trackEndSec(audio, audioEnd),
      videoStart: 0,
      videoEnd: 0,
      audioStart: audioCursor,
      audioEnd
    })
    audioCursor = audioEnd
  }
  return segments
}

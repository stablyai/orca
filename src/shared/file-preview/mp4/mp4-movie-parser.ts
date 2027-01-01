// Movie-level ISO BMFF / QuickTime parser and keyframe-indexed segment planner.

import { ascii4, findBox, iterateBoxes, readU64Safe, type Mp4BoxSlice } from './mp4-boxes'
import { parseAudioSampleEntry, parseEditList, parseVideoSampleEntry } from './mp4-sample-entries'
import { parseTrackSampleTable } from './mp4-sample-tables'

const FIRST_SEGMENT_MAX_BYTES = 384 * 1024
const FIRST_SEGMENT_MIN_DURATION_SEC = 0.25
const FIRST_AUDIO_SEGMENT_MAX_DURATION_SEC = 1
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
  const tkhdVer = bytes[tkhd.dataStart]!
  if (tkhd.end - tkhd.dataStart < (tkhdVer === 1 ? 96 : 84)) {
    return null
  }
  const trackId = view.getUint32(tkhd.dataStart + (tkhdVer === 1 ? 20 : 12), false)
  const matrixStart = tkhd.dataStart + (tkhdVer === 1 ? 52 : 40)
  const matrix = bytes.slice(matrixStart, matrixStart + 36)
  const widthFixed = view.getUint32(matrixStart + 36, false)
  const heightFixed = view.getUint32(matrixStart + 40, false)

  const mdhdVer = bytes[mdhd.dataStart]!
  if (mdhd.end - mdhd.dataStart < (mdhdVer === 1 ? 32 : 24)) {
    return null
  }
  const timescale = view.getUint32(mdhd.dataStart + (mdhdVer === 1 ? 20 : 12), false)
  const duration =
    mdhdVer === 1
      ? readU64Safe(view, mdhd.dataStart + 24)
      : view.getUint32(mdhd.dataStart + 16, false)
  const edit =
    timescale && duration !== null
      ? parseEditList(bytes, trak, movieTimescale, timescale, duration, kind)
      : null
  const stsd = findBox(bytes, stbl.dataStart, stbl.end, 'stsd')
  if (!timescale || duration === null || !edit || !stsd || stsd.end - stsd.dataStart < 16) {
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
    id: trackId || (kind === 'video' ? 1 : 2),
    kind,
    timescale,
    duration,
    codec: parsedEntry.codec,
    matrix,
    widthFixed,
    heightFixed,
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
  const mvhdVer = mvhd && mvhd.end - mvhd.dataStart >= 1 ? moovBytes[mvhd.dataStart]! : -1
  if (!mvhd || mvhd.end - mvhd.dataStart < (mvhdVer === 1 ? 32 : 24)) {
    return null
  }
  const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength)
  const timescale = view.getUint32(mvhd.dataStart + (mvhdVer === 1 ? 20 : 12), false)
  const duration =
    mvhdVer === 1
      ? readU64Safe(view, mvhd.dataStart + 24)
      : view.getUint32(mvhd.dataStart + 16, false)
  if (!timescale || duration === null || duration <= 0) {
    return null
  }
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

/** When the sample before `end` stops, in the track's own ticks. */
function trackEndTick(track: Mp4Track, end: number): number {
  return end < track.sampleCount
    ? track.sampleDts[end]!
    : track.sampleDts[end - 1]! + track.sampleDurations[end - 1]!
}

function nextVideoSegment(
  video: Mp4Track,
  audio: Mp4Track | null,
  keyframes: ReadonlySet<number> | null,
  previous: Mp4Segment | undefined
): Mp4Segment {
  const index = previous ? previous.index + 1 : 0
  const videoStart = previous?.videoEnd ?? 0
  const audioStart = previous?.audioEnd ?? 0
  const startsWithKeyframe = keyframes === null || keyframes.has(videoStart)
  const startSec = video.sampleDts[videoStart]! / video.timescale
  // Soft byte/duration budget: always include at least one sample so large 4K keyframes still stream.
  const maxBytes = previous ? SEGMENT_MAX_BYTES : FIRST_SEGMENT_MAX_BYTES
  const maxDurSec = previous ? SEGMENT_MAX_DURATION_SEC : FIRST_SEGMENT_MIN_DURATION_SEC
  let bytes = 0
  let videoEnd = videoStart
  let audioEnd = audioStart
  while (videoEnd < video.sampleCount) {
    if (videoEnd > videoStart && keyframes?.has(videoEnd)) {
      break
    }
    let nextBytes = bytes + video.sampleSizes[videoEnd]!
    let nextAudioEnd = audioEnd
    if (audio) {
      const cutTick = trackEndTick(video, videoEnd + 1)
      while (
        nextAudioEnd < audio.sampleCount &&
        tickLessThan(audio.sampleDts[nextAudioEnd]!, audio.timescale, cutTick, video.timescale)
      ) {
        nextBytes += audio.sampleSizes[nextAudioEnd++]!
      }
    }
    const durSec =
      (video.sampleDts[videoEnd]! + video.sampleDurations[videoEnd]!) / video.timescale - startSec
    if (videoEnd > videoStart && (nextBytes > maxBytes || durSec > maxDurSec)) {
      break
    }
    bytes = nextBytes
    audioEnd = nextAudioEnd
    videoEnd += 1
  }
  return {
    index,
    keyframeSegmentIndex: startsWithKeyframe || !previous ? index : previous.keyframeSegmentIndex,
    startsWithKeyframe,
    startSec,
    endSec: trackEndTick(video, videoEnd) / video.timescale,
    videoStart,
    videoEnd,
    audioStart,
    audioEnd
  }
}

function nextAudioSegment(audio: Mp4Track, previous: Mp4Segment | undefined): Mp4Segment {
  const index = previous ? previous.index + 1 : 0
  const audioStart = previous?.audioEnd ?? 0
  const startSec = audio.sampleDts[audioStart]! / audio.timescale
  const maxBytes = previous ? SEGMENT_MAX_BYTES : FIRST_SEGMENT_MAX_BYTES
  const maxDurSec = previous ? SEGMENT_MAX_DURATION_SEC : FIRST_AUDIO_SEGMENT_MAX_DURATION_SEC
  let bytes = 0
  let audioEnd = audioStart
  while (audioEnd < audio.sampleCount) {
    const nextBytes = bytes + audio.sampleSizes[audioEnd]!
    const durSec =
      (audio.sampleDts[audioEnd]! + audio.sampleDurations[audioEnd]!) / audio.timescale - startSec
    if (audioEnd > audioStart && (nextBytes > maxBytes || durSec > maxDurSec)) {
      break
    }
    bytes = nextBytes
    audioEnd += 1
  }
  return {
    index,
    keyframeSegmentIndex: index,
    startsWithKeyframe: true,
    startSec,
    endSec: trackEndTick(audio, audioEnd) / audio.timescale,
    videoStart: 0,
    videoEnd: 0,
    audioStart,
    audioEnd
  }
}

/** Splits the movie into byte-bounded, keyframe-indexed segments for instant startup and seeking. */
export function planMp4Segments({ video, audio }: Mp4Movie): Mp4Segment[] {
  const segments: Mp4Segment[] = []
  if (video) {
    if (video.keyframes.length > 0 && video.keyframes[0] !== 0) {
      return []
    }
    const keyframes = video.keyframes.length > 0 ? new Set(video.keyframes) : null
    while ((segments.at(-1)?.videoEnd ?? 0) < video.sampleCount) {
      segments.push(nextVideoSegment(video, audio, keyframes, segments.at(-1)))
    }
  }
  if (audio) {
    // Audio that plays on after the last frame, or all of it without video.
    while ((segments.at(-1)?.audioEnd ?? 0) < audio.sampleCount) {
      segments.push(nextAudioSegment(audio, segments.at(-1)))
    }
  }
  return segments
}

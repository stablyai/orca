// Codec sample-entry and edit-list parsers for ISO BMFF and QuickTime (.mov) tracks.

import { findBox, hex2, readI64Safe, readU64Safe, type Mp4BoxSlice } from './mp4-boxes'

function parseDescriptorLength(
  bytes: Uint8Array,
  offset: number,
  end: number
): { length: number; next: number } | null {
  let length = 0
  let pos = offset
  for (let i = 0; i < 4 && pos < end; i += 1) {
    const b = bytes[pos++]!
    length = (length << 7) | (b & 0x7f)
    if ((b & 0x80) === 0) {
      return { length, next: pos }
    }
  }
  return null
}

/** Extracts RFC 6381 mp4a codec string from an esds box payload (after 4-byte version/flags). */
function parseEsdsCodec(bytes: Uint8Array, start: number, end: number): string | null {
  let pos = start + 4
  let limit = end
  if (pos >= limit) {
    return null
  }
  if (bytes[pos] === 0x03) {
    const len = parseDescriptorLength(bytes, pos + 1, limit)
    if (!len || len.next + len.length > limit) {
      return null
    }
    limit = len.next + len.length
    pos = len.next + 2
    if (pos >= limit) {
      return null
    }
    const flags = bytes[pos++]!
    if (flags & 0x80) {
      pos += 2
    }
    if (flags & 0x40) {
      if (pos >= limit) {
        return null
      }
      pos += 1 + bytes[pos]!
    }
    if (flags & 0x20) {
      pos += 2
    }
  }
  if (pos >= limit || bytes[pos] !== 0x04) {
    return null
  }
  const decLen = parseDescriptorLength(bytes, pos + 1, limit)
  if (!decLen || decLen.length < 13 || decLen.next + decLen.length > limit) {
    return null
  }
  const decEnd = decLen.next + decLen.length
  const objectTypeIndication = bytes[decLen.next]!
  pos = decLen.next + 13
  if (objectTypeIndication !== 0x40) {
    return objectTypeIndication === 0x6b || objectTypeIndication === 0x69
      ? `mp4a.${hex2(objectTypeIndication).toLowerCase()}`
      : null
  }
  if (pos < decEnd && bytes[pos] === 0x05) {
    const ascLen = parseDescriptorLength(bytes, pos + 1, decEnd)
    if (!ascLen || ascLen.length < 1 || ascLen.next + ascLen.length > decEnd) {
      return null
    }
    const first = bytes[ascLen.next]!
    let audioObjectType = first >>> 3
    if (audioObjectType === 31 && ascLen.length >= 2) {
      audioObjectType = 32 + (((first & 0x07) << 3) | (bytes[ascLen.next + 1]! >>> 5))
    }
    if (audioObjectType > 0) {
      return `mp4a.40.${audioObjectType}`
    }
  }
  return 'mp4a.40.2'
}

/** Derives RFC 6381 HEVC codec string from an hvcC box payload. */
function parseHevcCodec(
  entryType: string,
  bytes: Uint8Array,
  start: number,
  end: number
): string | null {
  if (end - start < 13) {
    return null
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const b1 = bytes[start + 1]!
  const profileSpace = (b1 >>> 6) & 0x03
  const tierFlag = (b1 >>> 5) & 0x01
  const profileIdc = b1 & 0x1f
  const compatRaw = view.getUint32(start + 2, false)
  let compatReversed = 0
  for (let bit = 0; bit < 32; bit += 1) {
    if (compatRaw & (1 << bit)) {
      compatReversed |= 1 << (31 - bit)
    }
  }
  const levelIdc = bytes[start + 12]!
  const spaceStr = ['', 'A', 'B', 'C'][profileSpace] ?? ''
  const constraints: string[] = []
  for (let i = 6; i < 12; i += 1) {
    constraints.push(bytes[start + i]!.toString(16).toUpperCase())
  }
  while (constraints.length > 1 && constraints.at(-1) === '0') {
    constraints.pop()
  }
  return `${entryType}.${spaceStr}${profileIdc}.${(compatReversed >>> 0).toString(16).toUpperCase()}.${tierFlag ? 'H' : 'L'}${levelIdc}.${constraints.join('.')}`
}

function parseAvcCodec(
  entryType: string,
  bytes: Uint8Array,
  start: number,
  end: number
): string | null {
  return end - start < 4
    ? null
    : `${entryType}.${hex2(bytes[start + 1]!)}${hex2(bytes[start + 2]!)}${hex2(bytes[start + 3]!)}`
}

function parseVp9Codec(
  entryType: string,
  bytes: Uint8Array,
  start: number,
  end: number
): string | null {
  if (end - start < 8) {
    return null
  }
  const profile = String(bytes[start + 4]!).padStart(2, '0')
  const level = String(bytes[start + 5]!).padStart(2, '0')
  const bitDepth = String(bytes[start + 6]! >>> 4).padStart(2, '0')
  return `${entryType}.${profile}.${level}.${bitDepth}`
}

function parseAv1Codec(
  entryType: string,
  bytes: Uint8Array,
  start: number,
  end: number
): string | null {
  if (end - start < 4) {
    return null
  }
  const seqProfile = (bytes[start + 1]! >>> 5) & 0x07
  const seqLevel = String(bytes[start + 1]! & 0x1f).padStart(2, '0')
  const tier = bytes[start + 2]! & 0x80 ? 'H' : 'M'
  const highBitDepth = (bytes[start + 2]! >>> 6) & 1
  const twelveBit = (bytes[start + 2]! >>> 5) & 1
  const depth = highBitDepth ? (twelveBit ? '12' : '10') : '08'
  return `${entryType}.${seqProfile}.${seqLevel}${tier}.${depth}`
}

type VideoCodecReader = { configBox: string; parseCodec: typeof parseAvcCodec }

const AVC: VideoCodecReader = { configBox: 'avcC', parseCodec: parseAvcCodec }
const HEVC: VideoCodecReader = { configBox: 'hvcC', parseCodec: parseHevcCodec }
const VIDEO_CODECS = new Map<string, VideoCodecReader>([
  ['avc1', AVC],
  ['avc3', AVC],
  ['hvc1', HEVC],
  ['hev1', HEVC],
  ['vp09', { configBox: 'vpcC', parseCodec: parseVp9Codec }],
  ['av01', { configBox: 'av1C', parseCodec: parseAv1Codec }]
])

export function parseVideoSampleEntry(
  bytes: Uint8Array,
  entry: Mp4BoxSlice
): { codec: string; sampleEntry: Uint8Array } | null {
  const reader = VIDEO_CODECS.get(entry.type)
  if (!reader || entry.end - entry.dataStart < 78) {
    return null
  }
  const config = findBox(bytes, entry.dataStart + 78, entry.end, reader.configBox)
  const codec = config && reader.parseCodec(entry.type, bytes, config.dataStart, config.end)
  return codec ? { codec, sampleEntry: bytes.slice(entry.offset, entry.end) } : null
}

type Mp4aFormat = {
  channels: number
  sampleSizeBits: number
  sampleRate: number
  childrenStart: number
}

/** Reads ISO BMFF v0 and QuickTime v1/v2 layouts; null when the values don't fit an ISO v0 entry. */
function readMp4aFormat(bytes: Uint8Array, entry: Mp4BoxSlice): Mp4aFormat | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const d = entry.dataStart
  const version = view.getUint16(d + 8, false)
  let channels = view.getUint16(d + 16, false)
  const sampleSizeBits = view.getUint16(d + 18, false) || 16
  let sampleRate = view.getUint32(d + 24, false) >>> 16
  let childrenStart = d + 28
  if (version === 1) {
    childrenStart = d + 44
  } else if (version === 2) {
    if (entry.end - d < 64) {
      return null
    }
    sampleRate = Math.round(view.getFloat64(d + 32, false))
    channels = view.getUint32(d + 40, false)
    childrenStart = d + 64
  } else if (version !== 0) {
    return null
  }
  const fits =
    childrenStart <= entry.end && sampleRate >= 0 && sampleRate <= 0xffff && channels <= 0xffff
  return fits ? { channels, sampleSizeBits, sampleRate, childrenStart } : null
}

/** QuickTime may keep `esds` inside a `wave` box. */
function findEsds(bytes: Uint8Array, start: number, end: number): Mp4BoxSlice | null {
  const esds = findBox(bytes, start, end, 'esds')
  const wave = esds ? null : findBox(bytes, start, end, 'wave')
  return wave ? findBox(bytes, wave.dataStart, wave.end, 'esds') : esds
}

/** A clean ISO BMFF v0 mp4a entry (36-byte header + esds) for MSE/MMS. */
function buildMp4aEntry(format: Mp4aFormat, esdsBytes: Uint8Array): Uint8Array {
  const entry = new Uint8Array(36 + esdsBytes.byteLength)
  const view = new DataView(entry.buffer)
  view.setUint32(0, entry.byteLength, false)
  entry.set([0x6d, 0x70, 0x34, 0x61], 4)
  view.setUint16(14, 1, false)
  view.setUint16(24, format.channels || 2, false)
  view.setUint16(26, format.sampleSizeBits, false)
  view.setUint32(32, ((format.sampleRate || 48000) & 0xffff) << 16, false)
  entry.set(esdsBytes, 36)
  return entry
}

/** Parses ISO BMFF v0 or QuickTime v1/v2 audio sample entry and normalizes mp4a to ISO v0. */
export function parseAudioSampleEntry(
  bytes: Uint8Array,
  entry: Mp4BoxSlice
): { codec: string; sampleEntry: Uint8Array } | null {
  if (entry.end - entry.dataStart < 28) {
    return null
  }
  if (entry.type === 'Opus') {
    return { codec: 'opus', sampleEntry: bytes.slice(entry.offset, entry.end) }
  }
  const format = entry.type === 'mp4a' ? readMp4aFormat(bytes, entry) : null
  const esds = format && findEsds(bytes, format.childrenStart, entry.end)
  const codec = esds && parseEsdsCodec(bytes, esds.dataStart, esds.end)
  return codec
    ? { codec, sampleEntry: buildMp4aEntry(format, bytes.subarray(esds.offset, esds.end)) }
    : null
}

export function parseEditList(
  bytes: Uint8Array,
  trak: Mp4BoxSlice,
  movieTimescale: number,
  trackTimescale: number,
  trackDuration: number,
  kind: 'video' | 'audio'
): { editShift: number; editMediaTime: number } | null {
  const edts = findBox(bytes, trak.dataStart, trak.end, 'edts')
  const elst = edts ? findBox(bytes, edts.dataStart, edts.end, 'elst') : null
  if (!elst || elst.end - elst.dataStart < 8) {
    return { editShift: 0, editMediaTime: 0 }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = bytes[elst.dataStart]!
  const entryCount = view.getUint32(elst.dataStart + 4, false)
  if (entryCount === 0) {
    return { editShift: 0, editMediaTime: 0 }
  }
  const entrySize = version === 1 ? 20 : 12
  if (entryCount > 2 || elst.dataStart + 8 + entryCount * entrySize > elst.end) {
    return null
  }
  let editShift = 0
  let editMediaTime = 0
  let mediaEditDur = 0
  let sawEmptyEdit = false
  let sawMediaEdit = false
  for (let i = 0; i < entryCount; i += 1) {
    const base = elst.dataStart + 8 + i * entrySize
    const segDur = version === 1 ? readU64Safe(view, base) : view.getUint32(base, false)
    const mediaTime = version === 1 ? readI64Safe(view, base + 8) : view.getInt32(base + 4, false)
    const mediaRate = view.getUint32(base + (version === 1 ? 16 : 8), false)
    if (segDur === null || mediaTime === null || mediaRate !== 0x00010000) {
      return null
    }
    if (mediaTime === -1) {
      if (i !== 0 || sawEmptyEdit) {
        return null
      }
      sawEmptyEdit = true
      editShift = Math.round((segDur * trackTimescale) / movieTimescale)
    } else if (mediaTime >= 0) {
      if (sawMediaEdit) {
        return null
      }
      sawMediaEdit = true
      editMediaTime = mediaTime
      mediaEditDur = segDur
    } else {
      return null
    }
  }
  const maxPreroll = Math.round(trackTimescale * (kind === 'video' ? 0.5 : 0.1))
  // Reject non-destructive end trims (where edit duration is substantially shorter than track media).
  const expectedMediaSec = Math.max(0, (trackDuration - editMediaTime) / trackTimescale)
  if (mediaEditDur > 0 && expectedMediaSec - mediaEditDur / movieTimescale > 0.25) {
    return null
  }
  return editMediaTime > maxPreroll ? null : { editShift, editMediaTime }
}

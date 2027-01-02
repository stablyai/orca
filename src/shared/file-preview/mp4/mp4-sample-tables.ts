// ISO BMFF sample size, chunk-offset, duration, ctts, and sync-sample table parsers.

import { findBox, readU64Safe, type Mp4BoxSlice } from './mp4-boxes'

const MAX_SAMPLES_PER_TRACK = 1_000_000

type Mp4SampleTable = {
  sampleCount: number
  sampleSizes: Uint32Array
  sampleOffsets: Float64Array
  sampleDurations: Uint32Array
  sampleDts: Float64Array
  sampleCtts: Int32Array | null
  cttsSigned: boolean
  keyframes: Uint32Array
}

type Mp4Bytes = { bytes: Uint8Array; view: DataView }

type Mp4Table = { rowCount: number; rowsStart: number }

/** A table's rows after its 4-byte version and 4-byte row count; null when they don't fit its box. */
function readTable(view: DataView, box: Mp4BoxSlice, rowSize: number): Mp4Table | null {
  if (box.end - box.dataStart < 8) {
    return null
  }
  const rowCount = view.getUint32(box.dataStart + 4, false)
  const rowsStart = box.dataStart + 8
  return rowsStart + rowCount * rowSize > box.end ? null : { rowCount, rowsStart }
}

function readSampleSizes(view: DataView, stsz: Mp4BoxSlice): Uint32Array | null {
  if (stsz.end - stsz.dataStart < 12) {
    return null
  }
  const defaultSize = view.getUint32(stsz.dataStart + 4, false)
  const sampleCount = view.getUint32(stsz.dataStart + 8, false)
  if (sampleCount === 0 || sampleCount > MAX_SAMPLES_PER_TRACK) {
    return null
  }
  const sampleSizes = new Uint32Array(sampleCount)
  if (defaultSize > 0) {
    return sampleSizes.fill(defaultSize)
  }
  const sizesStart = stsz.dataStart + 12
  if (sizesStart + sampleCount * 4 > stsz.end) {
    return null
  }
  for (let i = 0; i < sampleCount; i += 1) {
    sampleSizes[i] = view.getUint32(sizesStart + i * 4, false)
  }
  return sampleSizes
}

function readChunkOffsets(view: DataView, box: Mp4BoxSlice, is64: boolean): Float64Array | null {
  const table = readTable(view, box, is64 ? 8 : 4)
  if (!table || table.rowCount === 0) {
    return null
  }
  const chunkOffsets = new Float64Array(table.rowCount)
  for (let i = 0; i < table.rowCount; i += 1) {
    const offset = is64
      ? readU64Safe(view, table.rowsStart + i * 8)
      : view.getUint32(table.rowsStart + i * 4, false)
    if (offset === null) {
      return null
    }
    chunkOffsets[i] = offset
  }
  return chunkOffsets
}

/** Each sample's place in the file: samples follow each other inside a chunk. */
function locateSamples(
  view: DataView,
  stsc: Mp4BoxSlice,
  sampleSizes: Uint32Array,
  chunkOffsets: Float64Array,
  fileSize: number
): Float64Array | null {
  const runs = readTable(view, stsc, 12)
  if (!runs || runs.rowCount === 0) {
    return null
  }
  const sampleCount = sampleSizes.length
  const chunkCount = chunkOffsets.length
  const sampleOffsets = new Float64Array(sampleCount)
  let sampleIdx = 0
  for (let i = 0; i < runs.rowCount; i += 1) {
    const run = runs.rowsStart + i * 12
    const firstChunk = view.getUint32(run, false)
    const samplesPerChunk = view.getUint32(run + 4, false)
    const sampleDescIndex = view.getUint32(run + 8, false)
    if (
      (i === 0 ? firstChunk !== 1 : firstChunk < 1) ||
      samplesPerChunk === 0 ||
      sampleDescIndex !== 1
    ) {
      return null
    }
    const nextFirstChunk = i + 1 < runs.rowCount ? view.getUint32(run + 12, false) : chunkCount + 1
    if (nextFirstChunk <= firstChunk || nextFirstChunk - 1 > chunkCount) {
      return null
    }
    const runSamples = (nextFirstChunk - firstChunk) * samplesPerChunk
    if (runSamples > sampleCount - sampleIdx) {
      return null
    }
    for (let chunk = firstChunk; chunk < nextFirstChunk; chunk += 1) {
      let pos = chunkOffsets[chunk - 1]!
      for (let s = 0; s < samplesPerChunk; s += 1) {
        const size = sampleSizes[sampleIdx]!
        if (pos < 0 || pos + size > fileSize) {
          return null
        }
        sampleOffsets[sampleIdx] = pos
        pos += size
        sampleIdx += 1
      }
    }
  }
  return sampleIdx === sampleCount ? sampleOffsets : null
}

function readDecodeTimes(
  { bytes, view }: Mp4Bytes,
  stbl: Mp4BoxSlice,
  sampleCount: number,
  startTime: number
): Pick<Mp4SampleTable, 'sampleDurations' | 'sampleDts'> | null {
  const stts = findBox(bytes, stbl.dataStart, stbl.end, 'stts')
  const table = stts && readTable(view, stts, 8)
  if (!table) {
    return null
  }
  const sampleDurations = new Uint32Array(sampleCount)
  const sampleDts = new Float64Array(sampleCount)
  let dts = startTime
  let sampleIdx = 0
  for (let i = 0; i < table.rowCount; i += 1) {
    const count = view.getUint32(table.rowsStart + i * 8, false)
    const delta = view.getUint32(table.rowsStart + 4 + i * 8, false)
    if (count > sampleCount - sampleIdx) {
      return null
    }
    for (let j = 0; j < count; j += 1) {
      sampleDurations[sampleIdx] = delta
      sampleDts[sampleIdx] = dts
      dts += delta
      sampleIdx += 1
    }
  }
  return sampleIdx === sampleCount ? { sampleDurations, sampleDts } : null
}

type CompositionOffsets = Pick<Mp4SampleTable, 'sampleCtts' | 'cttsSigned'>

function readCompositionOffsets(
  { bytes, view }: Mp4Bytes,
  stbl: Mp4BoxSlice,
  sampleCount: number
): CompositionOffsets | null {
  const ctts = findBox(bytes, stbl.dataStart, stbl.end, 'ctts')
  if (!ctts || ctts.end - ctts.dataStart < 8) {
    return { sampleCtts: null, cttsSigned: false }
  }
  const version = bytes[ctts.dataStart]!
  const table = readTable(view, ctts, 8)
  if ((version !== 0 && version !== 1) || !table) {
    return null
  }
  const sampleCtts = new Int32Array(sampleCount)
  let cttsSigned = false
  let sampleIdx = 0
  for (let i = 0; i < table.rowCount; i += 1) {
    const count = view.getUint32(table.rowsStart + i * 8, false)
    const offsetAt = table.rowsStart + 4 + i * 8
    const offset = version === 1 ? view.getInt32(offsetAt, false) : view.getUint32(offsetAt, false)
    if ((version === 0 && offset > 0x7fffffff) || sampleIdx + count > sampleCount) {
      return null
    }
    cttsSigned ||= offset < 0
    for (let j = 0; j < count; j += 1) {
      sampleCtts[sampleIdx] = offset
      sampleIdx += 1
    }
  }
  return sampleIdx === sampleCount ? { sampleCtts, cttsSigned } : null
}

/** Shifts video frames by -editMediaTime; null when one can't be shown. */
function shiftCompositionOffsets(
  { sampleCtts, cttsSigned }: CompositionOffsets,
  sampleDts: Float64Array,
  editMediaTime: number
): CompositionOffsets | null {
  const shiftedCtts = sampleCtts ?? new Int32Array(sampleDts.length)
  for (let i = 0; i < shiftedCtts.length; i += 1) {
    const shifted = shiftedCtts[i]! - editMediaTime
    if (shifted < -0x80000000 || shifted > 0x7fffffff) {
      return null
    }
    // MSE drops a frame shown before 0 (start trim, open-GOP leading frame) with its whole GOP.
    if (sampleDts[i]! + shifted < 0) {
      return null
    }
    shiftedCtts[i] = shifted
    cttsSigned ||= shifted < 0
  }
  return { sampleCtts: shiftedCtts, cttsSigned }
}

/** Zero-based key frames in rising order; empty when the track lists none. */
function readKeyframes(
  { bytes, view }: Mp4Bytes,
  stbl: Mp4BoxSlice,
  sampleCount: number
): Uint32Array | null {
  const stss = findBox(bytes, stbl.dataStart, stbl.end, 'stss')
  if (!stss) {
    return new Uint32Array(0)
  }
  const table = readTable(view, stss, 4)
  if (!table || table.rowCount === 0) {
    return null
  }
  const keyframes = new Uint32Array(table.rowCount)
  let prev = -1
  for (let i = 0; i < table.rowCount; i += 1) {
    const oneBased = view.getUint32(table.rowsStart + i * 4, false)
    const zeroBased = oneBased - 1
    if (oneBased < 1 || oneBased > sampleCount || zeroBased < prev) {
      return null
    }
    keyframes[i] = zeroBased
    prev = zeroBased
  }
  return keyframes
}

export function parseTrackSampleTable(
  bytes: Uint8Array,
  view: DataView,
  stbl: Mp4BoxSlice,
  kind: 'video' | 'audio',
  fileSize: number,
  edit: { editShift: number; editMediaTime: number }
): Mp4SampleTable | null {
  const file: Mp4Bytes = { bytes, view }
  const stsz = findBox(bytes, stbl.dataStart, stbl.end, 'stsz')
  const stsc = findBox(bytes, stbl.dataStart, stbl.end, 'stsc')
  const co64 = findBox(bytes, stbl.dataStart, stbl.end, 'co64')
  const chunkBox = co64 ?? findBox(bytes, stbl.dataStart, stbl.end, 'stco')
  // Refuse a track that lacks a table before expanding another: each can take megabytes on a phone.
  if (!stsz || !stsc || !chunkBox) {
    return null
  }
  const sampleSizes = readSampleSizes(view, stsz)
  const chunkOffsets = sampleSizes && readChunkOffsets(view, chunkBox, Boolean(co64))
  const sampleOffsets =
    chunkOffsets && locateSamples(view, stsc, sampleSizes, chunkOffsets, fileSize)
  if (!sampleOffsets) {
    return null
  }
  const sampleCount = sampleSizes.length
  const times = readDecodeTimes(file, stbl, sampleCount, edit.editShift)
  if (!times) {
    return null
  }
  let composition = readCompositionOffsets(file, stbl, sampleCount)
  // Audio keeps its offsets for WebKit/MSE compat.
  if (composition && kind === 'video' && edit.editMediaTime > 0) {
    composition = shiftCompositionOffsets(composition, times.sampleDts, edit.editMediaTime)
  }
  if (!composition) {
    return null
  }
  const keyframes = kind === 'video' ? readKeyframes(file, stbl, sampleCount) : new Uint32Array(0)
  if (!keyframes) {
    return null
  }
  return { sampleCount, sampleSizes, sampleOffsets, ...times, ...composition, keyframes }
}

// ISO BMFF sample size, chunk-offset, duration, ctts, and sync-sample table parsers.

import { iterateBoxes, readU64Safe, type Mp4BoxSlice } from './mp4-boxes'

const MAX_SAMPLES_PER_TRACK = 1_000_000

export type Mp4SampleTable = {
  sampleCount: number
  sampleSizes: Uint32Array
  sampleOffsets: Float64Array
  sampleDurations: Uint32Array
  sampleDts: Float64Array
  sampleCtts: Int32Array | null
  cttsSigned: boolean
  keyframes: Uint32Array
}

function parseSampleSizesAndOffsets(
  boxes: readonly Mp4BoxSlice[],
  view: DataView,
  fileSize: number
): { sampleCount: number; sampleSizes: Uint32Array; sampleOffsets: Float64Array } | null {
  const stsz = boxes.find((box) => box.type === 'stsz')
  const stsc = boxes.find((box) => box.type === 'stsc')
  const co64 = boxes.find((box) => box.type === 'co64')
  const stco = co64 ? null : boxes.find((box) => box.type === 'stco')
  const chunkBox = co64 ?? stco
  if (!stsz || !stsc || !chunkBox || stsz.end - stsz.dataStart < 12) {
    return null
  }
  const defaultSize = view.getUint32(stsz.dataStart + 4, false)
  const sampleCount = view.getUint32(stsz.dataStart + 8, false)
  if (sampleCount === 0 || sampleCount > MAX_SAMPLES_PER_TRACK) {
    return null
  }
  const is64 = Boolean(co64)
  if (chunkBox.end - chunkBox.dataStart < 8) {
    return null
  }
  const chunkCount = view.getUint32(chunkBox.dataStart + 4, false)
  if (
    chunkCount === 0 ||
    chunkCount > sampleCount ||
    chunkBox.dataStart + 8 + chunkCount * (is64 ? 8 : 4) > chunkBox.end
  ) {
    return null
  }
  if (stsc.end - stsc.dataStart < 8) {
    return null
  }
  const stscCount = view.getUint32(stsc.dataStart + 4, false)
  if (stscCount === 0 || stscCount > chunkCount || stsc.dataStart + 8 + stscCount * 12 > stsc.end) {
    return null
  }
  if (defaultSize === 0 && stsz.dataStart + 12 + sampleCount * 4 > stsz.end) {
    return null
  }
  const sampleSizes = new Uint32Array(sampleCount)
  if (defaultSize > 0) {
    sampleSizes.fill(defaultSize)
  } else {
    for (let i = 0; i < sampleCount; i += 1) {
      sampleSizes[i] = view.getUint32(stsz.dataStart + 12 + i * 4, false)
    }
  }
  const sampleOffsets = new Float64Array(sampleCount)
  let sampleIdx = 0
  for (let i = 0; i < stscCount; i += 1) {
    const firstChunk = view.getUint32(stsc.dataStart + 8 + i * 12, false)
    const samplesPerChunk = view.getUint32(stsc.dataStart + 12 + i * 12, false)
    const sampleDescIndex = view.getUint32(stsc.dataStart + 16 + i * 12, false)
    if (
      (i === 0 ? firstChunk !== 1 : firstChunk < 1) ||
      samplesPerChunk === 0 ||
      sampleDescIndex !== 1
    ) {
      return null
    }
    const nextFirstChunk =
      i + 1 < stscCount ? view.getUint32(stsc.dataStart + 8 + (i + 1) * 12, false) : chunkCount + 1
    if (nextFirstChunk <= firstChunk || nextFirstChunk - 1 > chunkCount) {
      return null
    }
    const runSamples = (nextFirstChunk - firstChunk) * samplesPerChunk
    if (runSamples > sampleCount - sampleIdx) {
      return null
    }
    for (let chunk = firstChunk; chunk < nextFirstChunk; chunk += 1) {
      // Valid stsc runs cover the chunks in order, exactly once.
      const offset = is64
        ? readU64Safe(view, chunkBox.dataStart + 8 + (chunk - 1) * 8)
        : view.getUint32(chunkBox.dataStart + 8 + (chunk - 1) * 4, false)
      if (offset === null) {
        return null
      }
      let pos = offset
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
  return sampleIdx === sampleCount ? { sampleCount, sampleSizes, sampleOffsets } : null
}

export function parseTrackSampleTable(
  bytes: Uint8Array,
  view: DataView,
  stbl: Mp4BoxSlice,
  kind: 'video' | 'audio',
  fileSize: number,
  edit: { editShift: number; editMediaTime: number }
): Mp4SampleTable | null {
  const boxes = iterateBoxes(bytes, stbl.dataStart, stbl.end)
  const sizes = parseSampleSizesAndOffsets(boxes, view, fileSize)
  if (!sizes) {
    return null
  }
  const { sampleCount } = sizes
  const stts = boxes.find((box) => box.type === 'stts')
  if (!stts || stts.end - stts.dataStart < 8) {
    return null
  }
  const sttsCount = view.getUint32(stts.dataStart + 4, false)
  if (stts.dataStart + 8 + sttsCount * 8 > stts.end) {
    return null
  }
  const sampleDurations = new Uint32Array(sampleCount)
  const sampleDts = new Float64Array(sampleCount)
  let dts = edit.editShift
  let durIdx = 0
  for (let i = 0; i < sttsCount; i += 1) {
    const count = view.getUint32(stts.dataStart + 8 + i * 8, false)
    const delta = view.getUint32(stts.dataStart + 12 + i * 8, false)
    if (count > sampleCount - durIdx) {
      return null
    }
    if (count === 1) {
      sampleDurations[durIdx] = delta
      sampleDts[durIdx] = dts
      dts += delta
      durIdx += 1
      continue
    }
    sampleDurations.fill(delta, durIdx, durIdx + count)
    for (let j = 0; j < count; j += 1) {
      sampleDts[durIdx] = dts
      dts += delta
      durIdx += 1
    }
  }
  if (durIdx !== sampleCount) {
    return null
  }
  let sampleCtts: Int32Array | null = null
  let cttsSigned = false
  const ctts = boxes.find((box) => box.type === 'ctts')
  if (ctts && ctts.end - ctts.dataStart >= 8) {
    const cttsVer = bytes[ctts.dataStart]!
    const cttsCount = view.getUint32(ctts.dataStart + 4, false)
    if ((cttsVer !== 0 && cttsVer !== 1) || ctts.dataStart + 8 + cttsCount * 8 > ctts.end) {
      return null
    }
    sampleCtts = new Int32Array(sampleCount)
    let cIdx = 0
    for (let i = 0; i < cttsCount; i += 1) {
      const count = view.getUint32(ctts.dataStart + 8 + i * 8, false)
      const off =
        cttsVer === 1
          ? view.getInt32(ctts.dataStart + 12 + i * 8, false)
          : view.getUint32(ctts.dataStart + 12 + i * 8, false)
      if ((cttsVer === 0 && off > 0x7fffffff) || cIdx + count > sampleCount) {
        return null
      }
      if (off < 0) {
        cttsSigned = true
      }
      sampleCtts.fill(off, cIdx, cIdx + count)
      cIdx += count
    }
    if (cIdx !== sampleCount) {
      return null
    }
  }
  if (kind === 'video' && edit.editMediaTime > 0) {
    // Shift video composition offsets by -editMediaTime; omit audio ctts for WebKit/MSE compat.
    sampleCtts ??= new Int32Array(sampleCount)
    for (let i = 0; i < sampleCount; i += 1) {
      const shifted = sampleCtts[i]! - edit.editMediaTime
      if (shifted < -0x80000000 || shifted > 0x7fffffff) {
        return null
      }
      // MSE drops a frame shown before 0 (start trim, open-GOP leading frame) with its whole GOP.
      if (sampleDts[i]! + shifted < 0) {
        return null
      }
      sampleCtts[i] = shifted
      if (shifted < 0) {
        cttsSigned = true
      }
    }
  }
  let keyframes = new Uint32Array(0)
  if (kind === 'video') {
    const stss = boxes.find((box) => box.type === 'stss')
    if (stss) {
      if (stss.end - stss.dataStart < 8) {
        return null
      }
      const count = view.getUint32(stss.dataStart + 4, false)
      if (count === 0 || stss.dataStart + 8 + count * 4 > stss.end) {
        return null
      }
      keyframes = new Uint32Array(count)
      let prev = -1
      for (let i = 0; i < count; i += 1) {
        const oneBased = view.getUint32(stss.dataStart + 8 + i * 4, false)
        const zeroBased = oneBased - 1
        if (oneBased < 1 || oneBased > sampleCount || zeroBased < prev) {
          return null
        }
        keyframes[i] = zeroBased
        prev = zeroBased
      }
    }
  }
  return { ...sizes, sampleDurations, sampleDts, sampleCtts, cttsSigned, keyframes }
}

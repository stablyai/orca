// Container checks for the HEIC/HEIF and TIFF files chat converts to JPEG, read before any decoder runs.

const META = 0x6d657461
const IPRP = 0x69707270
const IPCO = 0x6970636f
const COLR = 0x636f6c72
const ISPE = 0x69737065
const NCLX = 0x6e636c78
const PROF = 0x70726f66
const RICC = 0x72494343
const XYZ = 0x58595a20
// nclx colour_primaries code for Display P3 (SMPTE EG 432-1).
const NCLX_DISPLAY_P3 = 12
// D50-adapted Display P3 primaries, as an ICC profile's rXYZ, gXYZ and bXYZ tags carry them.
const DISPLAY_P3_ICC_PRIMARIES = [
  [0x7258595a, 0.5151, 0.2412, -0.0011],
  [0x6758595a, 0.292, 0.6922, 0.0419],
  [0x6258595a, 0.1571, 0.0666, 0.7841]
] as const

type Box = { type: number; payload: number; end: number }

/** The ISO-BMFF boxes between `start` and `end`; null when one runs past `end` (a truncated file). */
function boxes(view: DataView, start: number, end: number): Box[] | null {
  const found: Box[] = []
  for (let offset = start; offset < end;) {
    if (offset + 8 > end || found.length > 4096) {
      return null
    }
    const short = view.getUint32(offset)
    const header = short === 1 ? 16 : 8
    if (offset + header > end) {
      return null
    }
    const size = short === 1 ? Number(view.getBigUint64(offset + 8)) : short || end - offset
    if (size < header || offset + size > end) {
      return null
    }
    found.push({ type: view.getUint32(offset + 4), payload: offset + header, end: offset + size })
    offset += size
  }
  return found
}

/** Every top-level box fits the file; a decoder may render a truncated HEIC as a blank image. */
export function isoMediaBoxesComplete(view: DataView): boolean {
  return boxes(view, 0, view.byteLength) !== null
}

function iccProfileIsDisplayP3(view: DataView, start: number, end: number): boolean {
  if (start + 132 > end) {
    return false
  }
  const tags = Math.min(view.getUint32(start + 128), Math.floor((end - start - 132) / 12))
  let matched = 0
  for (let index = 0; index < tags; index += 1) {
    const entry = start + 132 + index * 12
    const primary = DISPLAY_P3_ICC_PRIMARIES.find(([tag]) => tag === view.getUint32(entry))
    if (!primary) {
      continue
    }
    const tag = start + view.getUint32(entry + 4)
    if (tag < start || tag + 20 > end || view.getUint32(tag) !== XYZ) {
      return false
    }
    for (let axis = 0; axis < 3; axis += 1) {
      if (Math.abs(view.getInt32(tag + 8 + axis * 4) / 65536 - primary[axis + 1]) > 0.005) {
        return false
      }
    }
    matched += 1
  }
  return matched === DISPLAY_P3_ICC_PRIMARIES.length
}

/** The largest image's pixel count (from `ispe`) and whether a `colr` property names Display P3,
 *  by nclx code or ICC primaries (iPhone photos do); null when the properties can't be found. */
export function heicImageProperties(view: DataView): { pixels: number; displayP3: boolean } | null {
  const find = (within: Box[] | null, type: number) => within?.find((box) => box.type === type)
  const meta = find(boxes(view, 0, view.byteLength), META)
  // `meta` is a full box: four bytes of version and flags precede its children.
  const iprp = meta && find(boxes(view, meta.payload + 4, meta.end), IPRP)
  const ipco = iprp && find(boxes(view, iprp.payload, iprp.end), IPCO)
  const properties = ipco && boxes(view, ipco.payload, ipco.end)
  if (!properties) {
    return null
  }
  let pixels = 0
  let displayP3 = false
  for (const { type, payload, end } of properties) {
    if (type === ISPE && payload + 12 <= end) {
      pixels = Math.max(pixels, view.getUint32(payload + 4) * view.getUint32(payload + 8))
    } else if (type === COLR && payload + 6 <= end) {
      const kind = view.getUint32(payload)
      displayP3 ||=
        kind === NCLX
          ? view.getUint16(payload + 4) === NCLX_DISPLAY_P3
          : (kind === PROF || kind === RICC) && iccProfileIsDisplayP3(view, payload + 4, end)
    }
  }
  return pixels > 0 ? { pixels, displayP3 } : null
}

// Bytes per value of each TIFF field type (BYTE, ASCII, SHORT, LONG, RATIONAL, ... DOUBLE, IFD).
const TIFF_TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4]
const TIFF_COMPRESSION = 259

/** The first directory of a TIFF: its compression and whether another page follows; null when a
 *  directory entry claims more data than the file holds, which a decoder would try to allocate.
 *  `nextOffset` is where the 4-byte pointer to the following directory sits. */
export function tiffFirstPage(
  view: DataView
): { compression: number; severalPages: boolean; nextOffset: number } | null {
  if (view.byteLength < 8) {
    return null
  }
  const little = view.getUint16(0) === 0x4949
  const first = view.getUint32(4, little)
  if (first + 2 > view.byteLength) {
    return null
  }
  const entries = view.getUint16(first, little)
  const next = first + 2 + entries * 12
  if (next + 4 > view.byteLength) {
    return null
  }
  let compression = 1
  for (let entry = first + 2; entry < next; entry += 12) {
    const tag = view.getUint16(entry, little)
    const type = view.getUint16(entry + 2, little)
    const bytes = view.getUint32(entry + 4, little) * (TIFF_TYPE_BYTES[type] ?? 1)
    if (bytes > 4 && view.getUint32(entry + 8, little) + bytes > view.byteLength) {
      return null
    }
    if (tag === TIFF_COMPRESSION) {
      compression =
        type === 3 ? view.getUint16(entry + 8, little) : view.getUint32(entry + 8, little)
    }
  }
  return { compression, severalPages: view.getUint32(next, little) !== 0, nextOffset: next }
}

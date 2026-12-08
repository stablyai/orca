import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import {
  clampUtf8TextPrefix,
  getUtf8ByteLength,
  isUtf8ByteLengthWithinLimit
} from '../text/utf8-byte-limits'

// ext4 limits names to 255 UTF-8 bytes; APFS and NTFS limit them to 255 characters.
const FILENAME_LIMIT = 255

/** `name` with `suffix` inserted at `stemEnd`, shortening the stem so the result stays a valid filename. */
export function insertBoundedFilenameSuffix(name: string, stemEnd: number, suffix: string): string {
  const stem = name.slice(0, stemEnd)
  const ext = name.slice(stemEnd)
  // A name already over 255 bytes lives on a filesystem that counts characters, not bytes.
  const countsBytes = isUtf8ByteLengthWithinLimit(name, FILENAME_LIMIT)
  const clampPrefix = countsBytes ? clampUtf8TextPrefix : sliceAtCodeUnitLimit
  const nameBudget = FILENAME_LIMIT - suffix.length
  const extSize = countsBytes ? getUtf8ByteLength(ext) : ext.length
  const shortenedStem = clampPrefix(stem, nameBudget - extSize)
  if (shortenedStem) {
    return `${shortenedStem}${suffix}${ext}`
  }
  // An oversized extension can leave no room for even the first character of the stem.
  return `${clampPrefix(name, nameBudget)}${suffix}`
}

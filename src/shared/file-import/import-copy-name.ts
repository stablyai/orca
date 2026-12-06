import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import {
  clampUtf8TextPrefix,
  getUtf8ByteLength,
  isUtf8ByteLengthWithinLimit
} from '../text/utf8-byte-limits'

// ext4 limits names to 255 UTF-8 bytes; APFS and NTFS limit them to 255 characters.
const COPY_NAME_LIMIT = 255

/** The nth copy's name: name copy.ext, then name copy 2.ext. Dotfiles retain their whole stem. */
export function copyNameCandidate(originalName: string, copy: number): string {
  const dotIndex = originalName.lastIndexOf('.')
  const stem = dotIndex > 0 ? originalName.slice(0, dotIndex) : originalName
  const ext = dotIndex > 0 ? originalName.slice(dotIndex) : ''
  const suffix = copy <= 1 ? ' copy' : ` copy ${copy}`
  // A name already over 255 bytes lives on a filesystem that counts characters, not bytes.
  const countsBytes = isUtf8ByteLengthWithinLimit(originalName, COPY_NAME_LIMIT)
  const clampPrefix = countsBytes ? clampUtf8TextPrefix : sliceAtCodeUnitLimit
  const nameBudget = COPY_NAME_LIMIT - suffix.length
  const extSize = countsBytes ? getUtf8ByteLength(ext) : ext.length
  const shortenedStem = clampPrefix(stem, nameBudget - extSize)
  if (shortenedStem) {
    return `${shortenedStem}${suffix}${ext}`
  }

  // An oversized extension can leave no room for even the first character of the stem.
  return `${clampPrefix(originalName, nameBudget)}${suffix}`
}

/** Choose the first free sibling: name.ext, name copy.ext, name copy 2.ext. */
export async function deconflictCopyName(
  originalName: string,
  isTaken: (name: string) => Promise<boolean>
): Promise<string> {
  if (!(await isTaken(originalName))) {
    return originalName
  }
  let counter = 1
  while (counter < 10000) {
    const candidate = copyNameCandidate(originalName, counter)
    if (!(await isTaken(candidate))) {
      return candidate
    }
    counter += 1
  }
  throw new Error(
    `Could not generate a unique name for '${originalName}' after ${counter} attempts`
  )
}

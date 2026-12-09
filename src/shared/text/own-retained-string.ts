import { copyUtf16SuffixToOwnedString } from './owned-utf16-suffix'

// V8 SlicedString::kMinLength. Shorter slices are already flat, so copying them is pure waste.
const MIN_SLICED_STRING_LENGTH = 13
// Reuse a module-level 8 KiB scratch buffer for small/medium strings to avoid per-line Buffer allocations.
const SCRATCH_MAX_CODE_UNITS = 4096

/** Lone surrogates and an unpaired trail must survive the round trip byte-for-byte. */
const ROUND_TRIP_PROBE = '\ud800a\udfff\u0000\u6f22'

let copyString: ((value: string) => string) | null = null

function detectBufferCopier(): ((value: string) => string) | null {
  const buffer = (globalThis as { Buffer?: typeof Buffer }).Buffer
  if (typeof buffer?.from !== 'function' || typeof buffer?.allocUnsafe !== 'function') {
    return null
  }
  let scratch: Buffer
  try {
    scratch = buffer.allocUnsafe(SCRATCH_MAX_CODE_UNITS * 2)
    const probeBytes = ROUND_TRIP_PROBE.length * 2
    scratch.write(ROUND_TRIP_PROBE, 0, probeBytes, 'utf16le')
    if (
      scratch.toString('utf16le', 0, probeBytes) !== ROUND_TRIP_PROBE ||
      buffer.from(ROUND_TRIP_PROBE, 'utf16le').toString('utf16le') !== ROUND_TRIP_PROBE
    ) {
      return null
    }
  } catch {
    return null
  }
  return (value) => {
    if (value.length <= SCRATCH_MAX_CODE_UNITS) {
      const bytes = value.length * 2
      scratch.write(value, 0, bytes, 'utf16le')
      return scratch.toString('utf16le', 0, bytes)
    }
    return buffer.from(value, 'utf16le').toString('utf16le')
  }
}

function resolveCopyString(): (value: string) => string {
  if (!copyString) {
    // Renderer/mobile lack Buffer; preserve code units with the block copier fallback.
    copyString =
      detectBufferCopier() ?? ((value: string) => copyUtf16SuffixToOwnedString(value, value.length))
  }
  return copyString
}

/** Copy retained tails: V8 SlicedStrings can pin megabytes of already-consumed parent chunks. */
export function ownRetainedString(value: string): string {
  if (value.length < MIN_SLICED_STRING_LENGTH) {
    return value
  }
  return resolveCopyString()(value)
}

/** Test-only: drop the memoized copier so a fallback path can be exercised. */
export function resetOwnRetainedStringCopier(): void {
  copyString = null
}

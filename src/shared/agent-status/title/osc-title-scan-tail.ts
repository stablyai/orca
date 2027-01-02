import { ownRetainedString } from '../../text/own-retained-string'
import { MAX_OSC_TITLE_CHARS } from './osc-title-extraction'

export const OSC_TITLE_SCAN_TAIL_LIMIT = 4096
const OSC_TITLE_PREFIX_LENGTH = 4
const OSC_TITLE_PREFIX_CHARS = Math.ceil(MAX_OSC_TITLE_CHARS / 2)
const OSC_TITLE_CODES = new Set(['0', '1', '2'])

export function extractOscTitleScanTail(input: string): string {
  const lastOsc = input.lastIndexOf('\x1b]')
  if (lastOsc !== -1) {
    const suffix = input.slice(lastOsc)
    if (!suffix.includes('\x07') && !suffix.includes('\x1b\\')) {
      // Own the tail so it stops pinning the consumed chunk it was sliced from.
      return ownRetainedString(extractIncompleteTitleOscTail(suffix))
    }
    return input.endsWith('\x1b') ? '\x1b' : ''
  }
  return input.endsWith('\x1b') ? '\x1b' : ''
}

// Bounded variant for title-only carries: an open title holds no ESC, so search back only to the
// last ESC within the cap; titles longer than the cap are dropped.
export function extractOpenOscTitleTail(input: string): string {
  const window =
    input.length > OSC_TITLE_SCAN_TAIL_LIMIT ? input.slice(-OSC_TITLE_SCAN_TAIL_LIMIT) : input
  const endsWithEsc = window.endsWith('\x1b')
  const start = window.lastIndexOf('\x1b', endsWithEsc ? window.length - 2 : window.length - 1)
  if (start === -1) {
    return endsWithEsc ? '\x1b' : ''
  }
  return extractOscTitleScanTail(window.slice(start))
}

function extractIncompleteTitleOscTail(suffix: string): string {
  const parameterEnd = suffix.indexOf(';', 2)
  if (parameterEnd === -1) {
    const partialParameter = suffix.slice(2)
    return ['', '0', '1', '2'].includes(partialParameter) ? trimOscTitleScanTail(suffix) : ''
  }
  const parameter = suffix.slice(2, parameterEnd)
  return OSC_TITLE_CODES.has(parameter) ? trimOscTitleScanTail(suffix) : ''
}

function trimOscTitleScanTail(value: string): string {
  if (value.length <= OSC_TITLE_SCAN_TAIL_LIMIT) {
    return value
  }
  // An ESC in the removed payload must not turn a cancelled title into a valid one.
  const escape = value.indexOf('\x1b', OSC_TITLE_PREFIX_LENGTH)
  if (escape !== -1 && escape !== value.length - 1) {
    return value.endsWith('\x1b') ? '\x1b' : ''
  }
  const prefixLength = OSC_TITLE_PREFIX_LENGTH + OSC_TITLE_PREFIX_CHARS
  const suffixBudget = OSC_TITLE_SCAN_TAIL_LIMIT - prefixLength
  return value.slice(0, prefixLength) + value.slice(-suffixBudget)
}

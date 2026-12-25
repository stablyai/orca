import { sliceTailAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

export const MAX_CONTEXT_CHARS = 36_000

export function trimAgentSessionContext(value: string, source = 'terminal output'): string {
  if (value.length <= MAX_CONTEXT_CHARS) {
    return value
  }
  let omitted = value.length - MAX_CONTEXT_CHARS
  // The marker uses budget too, so its own digit count changes how much is dropped.
  for (;;) {
    const marker = `\n\n[Earlier ${source} omitted: ${omitted} characters]\n\n`
    const tail = sliceTailAtCodeUnitLimit(value, MAX_CONTEXT_CHARS - marker.length)
    const actual = value.length - tail.length
    if (actual === omitted) {
      return `${marker}${tail}`
    }
    omitted = actual
  }
}

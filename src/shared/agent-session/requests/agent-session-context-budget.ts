import { sliceTailAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

export const MAX_CONTEXT_CHARS = 36_000
const DEFAULT_SOURCE_LABEL = 'terminal output'
const MAX_SOURCE_LABEL_CHARS = 200

export function trimAgentSessionContext(value: string, source = DEFAULT_SOURCE_LABEL): string {
  if (value.length <= MAX_CONTEXT_CHARS) {
    return value
  }
  // An oversized label would leave no room for the marker within the budget.
  const label = source.length > MAX_SOURCE_LABEL_CHARS ? DEFAULT_SOURCE_LABEL : source
  let omitted = value.length - MAX_CONTEXT_CHARS
  // The marker consumes budget, so the dropped count depends on its own digit width; iterate to a fixed point.
  for (;;) {
    const marker = `\n\n[Earlier ${label} omitted: ${omitted} characters]\n\n`
    const tail = sliceTailAtCodeUnitLimit(value, MAX_CONTEXT_CHARS - marker.length)
    const actual = value.length - tail.length
    if (actual === omitted) {
      return `${marker}${tail}`
    }
    omitted = actual
  }
}

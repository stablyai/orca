// The transcript order a pending-update queue replays in: virtualization and stream completion
// mount rows out of sequence, the transcript does not. Equal or unknown ranks tie into mount
// order — every queue sorts with a stable sort.
export function compareA2uiTranscriptOrder<T>(
  orderOf: (entry: T) => number | undefined
): (a: T, b: T) => number {
  return (a, b) => {
    const left = orderOf(a)
    const right = orderOf(b)
    if (left !== undefined && right !== undefined && left !== right) {
      return left - right
    }
    return 0
  }
}

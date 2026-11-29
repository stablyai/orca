/**
 * dispatched: the number given to the most recent write when it started.
 * live: the highest-numbered write that is still pending or has landed; failed writes drop out.
 */
export type ClipboardWriteSequenceSnapshot = { dispatched: number; live: number }

export const EMPTY_CLIPBOARD_WRITE_SEQUENCE: ClipboardWriteSequenceSnapshot = {
  dispatched: 0,
  live: 0
}

/** Numbers this window's clipboard writes when they start, so an older retry can tell a newer copy exists. */
export function createClipboardWriteSequence(
  options: {
    /** Runs when this window's own write lands, so other Orca windows can count it too. */
    onLocalWriteLanded?: () => void
  } = {}
) {
  const announce = (): void => {
    try {
      options.onLocalWriteLanded?.()
    } catch {
      // Cross-window notice is best effort; the local count already moved.
    }
  }
  let dispatched = 0
  let landed = 0
  const pending = new Set<number>()
  const live = (): number => {
    let highest = landed
    for (const seq of pending) {
      highest = Math.max(highest, seq)
    }
    return highest
  }
  return {
    snapshot: (): ClipboardWriteSequenceSnapshot => ({ dispatched, live: live() }),
    /** A write that bypasses the bridge (native copy): count it as already landed. */
    advance(): void {
      dispatched += 1
      landed = dispatched
      announce()
    },
    /** A write another Orca window made: count it without announcing it back. */
    advanceFromOtherWindow(): void {
      dispatched += 1
      landed = dispatched
    },
    track<T>(
      start: () => Promise<T>,
      didLand: (result: T) => boolean = () => true,
      /** A rejection that came after the write itself ran (e.g. an unconfirmed read-back) may have landed. */
      mayHaveLandedOnError: (error: unknown) => boolean = () => false
    ): Promise<T> {
      dispatched += 1
      const seq = dispatched
      pending.add(seq)
      let write: Promise<T>
      try {
        write = start()
      } catch (error) {
        pending.delete(seq)
        throw error
      }
      return write.then(
        (result) => {
          pending.delete(seq)
          if (didLand(result)) {
            landed = Math.max(landed, seq)
            announce()
          }
          return result
        },
        (error: unknown) => {
          pending.delete(seq)
          if (mayHaveLandedOnError(error)) {
            landed = Math.max(landed, seq)
            announce()
          }
          throw error
        }
      )
    }
  }
}

export function readClipboardWriteSequence(value: unknown): ClipboardWriteSequenceSnapshot {
  if (
    typeof value === 'object' &&
    value !== null &&
    'dispatched' in value &&
    'live' in value &&
    typeof value.dispatched === 'number' &&
    typeof value.live === 'number'
  ) {
    return { dispatched: value.dispatched, live: value.live }
  }
  return EMPTY_CLIPBOARD_WRITE_SEQUENCE
}

/** Counts this renderer's completed clipboard writes so an older retry can tell a newer copy landed. */
export function createClipboardWriteSequence() {
  let value = 0
  return {
    current: (): number => value,
    advance: (): void => {
      value += 1
    },
    track<T>(write: Promise<T>): Promise<T> {
      return write.then((result) => {
        value += 1
        return result
      })
    }
  }
}

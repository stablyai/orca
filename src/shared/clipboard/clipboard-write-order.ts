// Order a deferred automatic copy against newer write requests in this renderer.
export function createClipboardWriteOrder() {
  let revision = 0
  function begin(): void {
    revision++
  }
  function track<T, R>(write: (value: T) => R) {
    return (value: T): R => {
      begin()
      return write(value)
    }
  }
  return { current: () => revision, begin, track }
}

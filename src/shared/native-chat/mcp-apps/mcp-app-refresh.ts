/** One pending retry or refresh per reader. Disposing also invalidates an in-flight read. */
export function createMcpAppRefresh() {
  let timer: ReturnType<typeof setTimeout> | undefined
  let active = true
  return {
    get active() {
      return active
    },
    schedule(callback: () => void, delay: number) {
      if (active) {
        clearTimeout(timer)
        timer = setTimeout(callback, delay)
      }
    },
    dispose() {
      active = false
      clearTimeout(timer)
    }
  }
}

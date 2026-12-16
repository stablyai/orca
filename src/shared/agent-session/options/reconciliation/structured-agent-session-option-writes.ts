export function createStructuredAgentSessionOptionWrites({
  started,
  settled
}: {
  started: () => void
  settled: (readback: boolean) => void
}) {
  const writes = { current: { count: 0, readback: false } }
  return {
    writes,
    beginOptionWrite(_id: string) {
      const pending = writes.current
      pending.count += 1
      started()
      let finished = false
      return (readback: boolean) => {
        if (finished || writes.current !== pending) {
          return
        }
        finished = true
        pending.count -= 1
        pending.readback ||= readback
        if (pending.count === 0) {
          settled(pending.readback)
        }
      }
    }
  }
}

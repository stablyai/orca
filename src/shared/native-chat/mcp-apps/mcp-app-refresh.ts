import type { McpAppSnapshot } from './native-chat-mcp-app'

type PreviewTerminal = Pick<McpAppSnapshot, 'input' | 'result' | 'cancelled' | 'unavailable'>

// Browser requests bypass the tool bridge. Wait for success before mounting server HTML.
export function canRunMcpApp(snapshot: McpAppSnapshot): boolean {
  if (snapshot.preview || snapshot.cancelled !== undefined) {
    return false
  }
  if (snapshot.unavailable) {
    return snapshot.verifiedResources === true
  }
  const result = snapshot.result
  return (
    !!result &&
    Array.isArray(result.content) &&
    (result.isError === undefined || result.isError === false)
  )
}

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

/** A terminal journal rewrite can be refused. Probe only live previews, without downloading HTML. */
export function watchMcpAppPreview(
  check: () => Promise<PreviewTerminal | undefined>,
  finish: (terminal: PreviewTerminal) => void
): () => void {
  const reader = createMcpAppRefresh()
  const schedule = () => reader.schedule(() => void poll(), 5000)
  const poll = async () => {
    const terminal = await check().catch(() => undefined)
    if (!reader.active) {
      return
    }
    if (terminal?.result || terminal?.cancelled) {
      finish({
        input: terminal.input,
        result: terminal.result,
        cancelled: terminal.cancelled,
        unavailable: terminal.unavailable
      })
    } else {
      schedule()
    }
  }
  schedule()
  return reader.dispose
}

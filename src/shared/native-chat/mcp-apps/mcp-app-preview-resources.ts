import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../concurrency/abort-signal-reason'
import type { McpAppToolResult } from './native-chat-mcp-app'

// A preview may request server data as soon as the app initializes.
export function createPreviewResourceGate(read: (uri: string) => Promise<unknown>) {
  let running = false
  let complete!: (ready: boolean) => void
  const completed = new Promise<boolean>((resolve) => {
    complete = resolve
  })
  return {
    update(call: { result: McpAppToolResult | null; cancelled?: string }) {
      running = !call.result && !call.cancelled
      if (!running) {
        complete(!!call.result && !call.result.isError && !call.cancelled)
      }
    },
    async read(uri: string, signal: AbortSignal) {
      if (running) {
        const ready = await waitForPromiseWithSignal(completed, signal)
        throwIfSignalAborted(signal)
        if (!ready) {
          throw new Error('The app preview did not complete successfully.')
        }
      }
      return read(uri)
    }
  }
}

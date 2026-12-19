import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../concurrency/abort-signal-reason'
import type { McpAppToolResult } from './native-chat-mcp-app'

// A preview may request server data as soon as the app initializes.
export function createPreviewResourceGate(
  read: (uri: string, signal: AbortSignal) => Promise<unknown>
) {
  let outcome: boolean | undefined
  let complete!: (ready: boolean) => void
  const completed = new Promise<boolean>((resolve) => {
    complete = resolve
  })
  return {
    update(call: {
      result: McpAppToolResult | null
      cancelled?: string
      verifiedResources?: boolean
    }) {
      if (outcome === undefined && (call.result || call.cancelled)) {
        outcome =
          !call.cancelled && (!!call.verifiedResources || (!!call.result && !call.result.isError))
        complete(outcome)
      }
    },
    async read(uri: string, signal: AbortSignal) {
      throwIfSignalAborted(signal)
      const ready = outcome ?? (await waitForPromiseWithSignal(completed, signal))
      throwIfSignalAborted(signal)
      if (!ready) {
        throw new Error('The app preview did not complete successfully.')
      }
      return read(uri, signal)
    }
  }
}

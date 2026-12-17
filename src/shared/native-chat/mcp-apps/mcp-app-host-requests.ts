import type { AfterMcpAppDelivery, McpAppDelivery, McpAppHostOptions } from './mcp-app-host-types'

const MAX_PENDING_REQUESTS = 16
type JsonRpcId = string | number

export function createMcpAppHostRequests(
  post: McpAppHostOptions['post'],
  fail: (id: JsonRpcId, code: number, message: string) => void
) {
  const pending = new Set<{ id: JsonRpcId; controller: AbortController }>()
  function answer(
    id: JsonRpcId,
    run: (signal: AbortSignal, afterDelivery: AfterMcpAppDelivery) => Promise<unknown>
  ) {
    if (pending.size >= MAX_PENDING_REQUESTS) {
      fail(id, -32000, 'Too many requests in flight.')
      return
    }
    const request = { id, controller: new AbortController() }
    pending.add(request)
    const { signal } = request.controller
    let notify: McpAppDelivery | undefined
    const finish = (received: boolean) => {
      pending.delete(request)
      notify?.(received && !signal.aborted)
      notify = undefined
    }
    void run(signal, (callback) => {
      notify = callback
    }).then(
      (result) => {
        if (signal.aborted) {
          finish(false)
          return
        }
        const message = { jsonrpc: '2.0', id, result }
        if (notify) {
          // Keep cancellation live until the document confirms dispatch on its private port.
          post(message, finish)
        } else {
          pending.delete(request)
          post(message)
        }
      },
      (error: unknown) => {
        finish(false)
        if (!signal.aborted) {
          fail(
            id,
            -32000,
            error instanceof Error && error.message.trim() ? error.message : 'Request failed.'
          )
        }
      }
    )
  }
  return {
    answer,
    cancel(id: JsonRpcId) {
      // Keep the in-flight slot occupied until the work settles.
      for (const request of pending) {
        if (request.id === id) {
          request.controller.abort()
        }
      }
    },
    abortPending() {
      pending.forEach((request) => request.controller.abort())
      pending.clear()
    }
  }
}

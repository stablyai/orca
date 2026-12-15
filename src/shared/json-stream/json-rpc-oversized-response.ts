export const OVERSIZED_JSON_RPC_RESPONSE_ERROR_CODE = -32001

export type OversizedJsonRpcResponseMeta = {
  observedBytes: number
  maxLineBytes: number
}

/**
 * Formats a compact synthetic JSON-RPC error response for an oversized response line discarded by
 * the relay, so the client fails only that request instead of terminating the agent process.
 */
export function formatOversizedJsonRpcResponse(
  id: number,
  observedBytes: number,
  maxLineBytes: number
): string {
  return JSON.stringify({
    id,
    error: {
      code: OVERSIZED_JSON_RPC_RESPONSE_ERROR_CODE,
      message: `JSON-RPC response exceeded ${maxLineBytes} byte relay limit (${observedBytes} bytes)`,
      data: {
        orcaOversizedResponse: true,
        observedBytes,
        maxLineBytes
      }
    }
  })
}

/** Extracts oversized-response metadata from a synthetic relay JSON-RPC error object, if present. */
export function readOversizedJsonRpcResponseMeta(
  error: Record<string, unknown>
): OversizedJsonRpcResponseMeta | null {
  const data = error.data
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return null
  }
  const record = data as Record<string, unknown>
  if (
    record.orcaOversizedResponse !== true ||
    typeof record.observedBytes !== 'number' ||
    typeof record.maxLineBytes !== 'number'
  ) {
    return null
  }
  return {
    observedBytes: record.observedBytes,
    maxLineBytes: record.maxLineBytes
  }
}

/** A relay's stand-in for a JSON-RPC response it dropped for size, so only that request fails. */
export function oversizedResponseLine(id: number, observedBytes: number, maxBytes: number): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id,
    error: {
      code: -32001,
      message: `response over the ${maxBytes} byte relay limit`,
      data: { orcaOversizedResponse: { observedBytes, maxBytes } }
    }
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** The sizes a relay's stand-in names, or null for any other error. */
export function readOversizedResponse(
  error: Record<string, unknown>
): { observedBytes: number; maxBytes: number } | null {
  const sizes = isRecord(error.data) ? error.data.orcaOversizedResponse : undefined
  return isRecord(sizes) &&
    typeof sizes.observedBytes === 'number' &&
    typeof sizes.maxBytes === 'number'
    ? { observedBytes: sizes.observedBytes, maxBytes: sizes.maxBytes }
    : null
}

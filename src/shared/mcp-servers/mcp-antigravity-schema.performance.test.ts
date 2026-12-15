// Guards #63811: each RE2 pattern check is charged to the cooperative slice budget, so a schema
// with thousands of `patternProperties` keys still yields to the event loop between slices.
import { describe, expect, it, vi } from 'vitest'
import { normalizeMcpToolsListResultAsync } from './mcp-antigravity-schema'

describe('normalizeMcpToolsListResultAsync pattern budget', () => {
  it('yields once per 512 pattern checks', async () => {
    const patternProperties = Object.fromEntries(
      Array.from({ length: 2048 }, (_, i) => [`^k${i}$`, true])
    )
    const yields = vi.spyOn(globalThis, 'setImmediate')
    try {
      await normalizeMcpToolsListResultAsync({
        tools: [{ name: 't', inputSchema: { type: 'object', patternProperties } }]
      })
      // 1 schema node + 2048 pattern checks against a 512-node slice.
      expect(yields).toHaveBeenCalledTimes(4)
    } finally {
      yields.mockRestore()
    }
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'

describe('yieldToEventLoop', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('uses setImmediate instead of MessageChannel in Node/main when globalThis.window is polyfilled', async () => {
    const realSetImmediate = globalThis.setImmediate
    const realMessageChannel = globalThis.MessageChannel
    let setImmediateCalls = 0
    let messageChannelCalls = 0

    vi.resetModules()
    vi.stubEnv('VITEST', '')
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('setImmediate', (callback: () => void) => {
      setImmediateCalls += 1
      return realSetImmediate(callback)
    })
    vi.stubGlobal(
      'MessageChannel',
      class TrackedMessageChannel extends realMessageChannel {
        constructor() {
          super()
          messageChannelCalls += 1
        }
      }
    )

    const { yieldToEventLoop } = await import('./event-loop-yield')
    await yieldToEventLoop()

    expect(setImmediateCalls).toBe(1)
    expect(messageChannelCalls).toBe(0)
  })

  it('uses MessageChannel instead of setImmediate in a renderer DOM environment', async () => {
    const realSetImmediate = globalThis.setImmediate
    const realMessageChannel = globalThis.MessageChannel
    const channels: MessageChannel[] = []
    let setImmediateCalls = 0

    vi.resetModules()
    vi.stubEnv('VITEST', '')
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('document', {})
    vi.stubGlobal('setImmediate', (callback: () => void) => {
      setImmediateCalls += 1
      return realSetImmediate(callback)
    })
    vi.stubGlobal(
      'MessageChannel',
      class TrackedMessageChannel extends realMessageChannel {
        constructor() {
          super()
          channels.push(this)
        }
      }
    )

    try {
      const { yieldToEventLoop } = await import('./event-loop-yield')
      await yieldToEventLoop()
    } finally {
      for (const channel of channels) {
        channel.port1.close()
        channel.port2.close()
      }
    }

    expect(setImmediateCalls).toBe(0)
    expect(channels).toHaveLength(1)
  })
})

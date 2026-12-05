import { describe, expect, it } from 'vitest'
import { createMcpAppHostBridge } from './mcp-app-host-bridge'
import type { McpAppHostHandlers } from './mcp-app-view-actions'
import { McpAppHostError } from './mcp-app-protocol'
import type { McpAppToolResult } from './mcp-app-view-record'

type Sent = { id?: unknown; method?: string; params?: unknown; result?: unknown; error?: unknown }

function harness(handlers: McpAppHostHandlers = {}, clock = { now: 0 }) {
  const sent: Sent[] = []
  const bridge = createMcpAppHostBridge({
    send: (message) => void sent.push(message),
    hostInfo: { name: 'orca', version: '1.0.0' },
    hostCapabilities: () => ({ serverTools: {} }),
    hostContext: () => ({ displayMode: 'inline', theme: 'dark' }),
    handlers,
    now: () => clock.now
  })
  const request = (id: number, method: string, params?: unknown): void =>
    bridge.receive({ jsonrpc: '2.0', id, method, params })
  const notify = (method: string, params?: unknown): void =>
    bridge.receive({ jsonrpc: '2.0', method, params })
  const connect = (modes?: string[]): void => {
    request(1, 'ui/initialize', {
      appCapabilities: modes ? { availableDisplayModes: modes } : {},
      protocolVersion: '2026-01-26'
    })
    notify('ui/notifications/initialized')
  }
  const settled = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { bridge, sent, request, notify, connect, settled, clock }
}

describe('MCP App host bridge', () => {
  it('sends the view nothing before initialized, then its input once and only then the result', async () => {
    const { bridge, sent, request, notify, settled } = harness()
    bridge.setToolResult({ content: [], structuredContent: { count: 3 } })
    bridge.setToolInput({ start: 3 })
    bridge.hostContextChanged()
    request(7, 'ping')
    request(8, 'tools/call', { name: 'add' })
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 7, result: {} },
      { jsonrpc: '2.0', id: 8, error: { code: -32600, message: 'The view is not initialized.' } }
    ])

    request(1, 'ui/initialize', { appCapabilities: {}, protocolVersion: '2026-01-26' })
    await settled()
    expect(sent[2]).toMatchObject({
      id: 1,
      result: { protocolVersion: '2026-01-26', hostInfo: { name: 'orca' } }
    })
    expect(sent).toHaveLength(3)

    notify('ui/notifications/initialized')
    bridge.setToolInput({ start: 99 })
    bridge.setToolResult({ content: [] })
    expect(sent.slice(3)).toEqual([
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-input',
        params: { arguments: { start: 3 } }
      },
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-result',
        params: { content: [], structuredContent: { count: 3 } }
      }
    ])
  })

  it('tells a view that loads again its input and result again', async () => {
    const { bridge, sent, request, notify, connect, settled } = harness()
    bridge.setToolInput({ start: 3 })
    bridge.setToolResult({ content: [] })
    connect()
    await settled()
    const before = sent.length
    request(2, 'ui/initialize', { appCapabilities: {}, protocolVersion: '2026-01-26' })
    await settled()
    notify('ui/notifications/initialized')
    expect(sent.slice(before).map((message) => message.method ?? message.id)).toEqual([
      2,
      'ui/notifications/tool-input',
      'ui/notifications/tool-result'
    ])
  })

  it('holds a result until the input is known', () => {
    const { bridge, sent, connect } = harness()
    connect()
    bridge.setToolCancelled('stopped')
    expect(sent.filter((message) => message.method?.startsWith('ui/notifications/tool'))).toEqual(
      []
    )
    bridge.setToolInput(null)
    expect(sent.slice(-2).map((message) => message.method)).toEqual([
      'ui/notifications/tool-input',
      'ui/notifications/tool-cancelled'
    ])
  })

  it('answers a tool call under its own id, with the result or the refusal', async () => {
    const { sent, request, connect, settled } = harness({
      callTool: async (name, args) => {
        if (name === 'forbidden') {
          throw new McpAppHostError('Not allowed.')
        }
        return { content: [], structuredContent: { name, args } }
      }
    })
    connect()
    request(21, 'tools/call', { name: 'add', arguments: { by: 2 } })
    request(22, 'tools/call', { name: 'forbidden' })
    request(23, 'tools/call', { arguments: {} })
    request(24, 'sampling/createMessage', {})
    await settled()
    const byId = (id: number): Sent | undefined => sent.find((message) => message.id === id)
    expect(byId(21)?.result).toEqual({
      content: [],
      structuredContent: { name: 'add', args: { by: 2 } }
    })
    expect(byId(22)?.error).toEqual({ code: -32000, message: 'Not allowed.' })
    expect(byId(23)?.error).toMatchObject({ code: -32602 })
    expect(byId(24)?.error).toMatchObject({ code: -32601 })
  })

  it('drops what is not JSON-RPC and what is too large, without answering or throwing', () => {
    const { bridge, sent, connect } = harness()
    connect()
    const before = sent.length
    const cyclic: Record<string, unknown> = { jsonrpc: '2.0', id: 5, method: 'ping' }
    cyclic.self = cyclic
    for (const data of [
      null,
      'ping',
      { id: 1, method: 'ping' },
      { jsonrpc: '2.0', id: {}, method: 'ping' },
      { jsonrpc: '2.0', id: 9, method: 'ping', params: 'x'.repeat(1024 * 1024 + 1) },
      cyclic
    ]) {
      bridge.receive(data)
    }
    expect(sent).toHaveLength(before)
  })

  it('opens a link or takes a message only as often as its cooldown allows', async () => {
    const opened: string[] = []
    const { sent, request, connect, settled, clock } = harness({
      openLink: (url) => {
        opened.push(url)
        return true
      }
    })
    connect()
    request(31, 'ui/open-link', { url: 'https://example.com/a' })
    request(32, 'ui/open-link', { url: 'https://example.com/b' })
    request(33, 'ui/open-link', { url: 'javascript:alert(1)' })
    clock.now = 5_000
    request(34, 'ui/open-link', { url: 'https://example.com/c' })
    await settled()
    expect(opened).toEqual(['https://example.com/a', 'https://example.com/c'])
    expect(sent.find((message) => message.id === 32)?.result).toEqual({ isError: true })
    expect(sent.find((message) => message.id === 33)?.error).toMatchObject({ code: -32602 })
  })

  it('never switches a view to a display mode it did not declare', async () => {
    const asked: string[] = []
    const { sent, request, connect, settled } = harness({
      requestDisplayMode: (mode) => {
        asked.push(mode)
        return mode
      }
    })
    connect(['inline', 'fullscreen'])
    request(41, 'ui/request-display-mode', { mode: 'pip' })
    request(42, 'ui/request-display-mode', { mode: 'fullscreen' })
    await settled()
    expect(asked).toEqual(['fullscreen'])
    expect(sent.find((message) => message.id === 41)?.result).toEqual({ mode: 'inline' })
    expect(sent.find((message) => message.id === 42)?.result).toEqual({ mode: 'fullscreen' })
  })

  it('drops an answer owed to a document that loaded again, and tells the new one what changed while it started', async () => {
    let finish: (value: McpAppToolResult) => void = () => undefined
    let theme: 'dark' | 'light' = 'dark'
    const sent: Sent[] = []
    const bridge = createMcpAppHostBridge({
      send: (message) => void sent.push(message),
      hostInfo: { name: 'orca', version: '1.0.0' },
      hostCapabilities: () => ({}),
      hostContext: () => ({ displayMode: 'inline', theme }),
      handlers: {
        callTool: () => new Promise<McpAppToolResult>((resolve) => (finish = resolve))
      }
    })
    const init = (id: number): void =>
      bridge.receive({ jsonrpc: '2.0', id, method: 'ui/initialize', params: {} })
    const initialized = (): void =>
      bridge.receive({ jsonrpc: '2.0', method: 'ui/notifications/initialized' })
    init(1)
    initialized()
    bridge.receive({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'slow' } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    init(1)
    await new Promise((resolve) => setTimeout(resolve, 0))
    theme = 'light'
    bridge.hostContextChanged()
    initialized()
    finish({ content: [] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sent.some((message) => message.id === 5)).toBe(false)
    expect(sent.at(-1)).toMatchObject({
      method: 'ui/notifications/host-context-changed',
      params: { theme: 'light' }
    })
  })
})

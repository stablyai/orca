// @vitest-environment happy-dom
import * as React from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult,
  AgentSessionMcpServer
} from '../options/protocol/agent-session-mcp'
import { createAgentSessionMcpPanelHook } from './use-agent-session-mcp-panel'

const useAgentSessionMcpPanel = createAgentSessionMcpPanelHook(React)

const figma: AgentSessionMcpServer = {
  name: 'figma',
  status: 'connected',
  source: 'user',
  toolCount: 12,
  error: null,
  canSignIn: true,
  canSignInAgain: true,
  canReconnect: true,
  canToggle: true
}

const signIn = {
  server: 'figma',
  url: 'https://example.com/oauth',
  finish: 'callback'
} as const

describe('signing in again to a connected server', () => {
  afterEach(cleanup)

  it('stays in progress across a status read until Done reconnects the server', async () => {
    const request = vi.fn(
      async (operation: AgentSessionMcpOperation): Promise<AgentSessionMcpResult> =>
        operation.action === 'signIn'
          ? { status: 'ok', servers: [figma], signIn }
          : { status: 'ok', servers: [figma] }
    )
    const { result } = renderHook(() => useAgentSessionMcpPanel(request, vi.fn()))
    await act(async () => {})

    await act(async () => result.current.run({ action: 'signIn', server: 'figma' }))
    expect(result.current.signIn).toEqual({ ...signIn, again: true })

    await act(async () => result.current.retry())
    expect(result.current.signIn).toEqual({ ...signIn, again: true })

    await act(async () => result.current.run({ action: 'reconnect', server: 'figma' }))
    expect(result.current.signIn).toBeNull()
  })

  it('ends when Done succeeds even if the server still reads as connecting', async () => {
    let servers: AgentSessionMcpServer[] = [figma]
    let reconnects = 0
    const request = vi.fn(
      async (operation: AgentSessionMcpOperation): Promise<AgentSessionMcpResult> => {
        if (operation.action === 'signIn') {
          return { status: 'ok', servers, signIn }
        }
        if (operation.action === 'reconnect' && ++reconnects === 1) {
          return { status: 'failed', message: 'offline' }
        }
        if (operation.action === 'reconnect') {
          servers = [{ ...figma, status: 'pending' }]
        }
        return { status: 'ok', servers }
      }
    )
    const { result } = renderHook(() => useAgentSessionMcpPanel(request, vi.fn()))
    await act(async () => {})
    await act(async () => result.current.run({ action: 'signIn', server: 'figma' }))

    await act(async () => result.current.run({ action: 'reconnect', server: 'figma' }))
    expect(result.current.signIn).toEqual({ ...signIn, again: true })

    await act(async () => result.current.run({ action: 'reconnect', server: 'figma' }))
    expect(result.current.signIn).toBeNull()

    servers = [figma]
    await act(async () => result.current.retry())
    expect(result.current.signIn).toBeNull()
  })

  it('is again when the server was connected as the sign-in began, whatever it reads after', async () => {
    let servers: AgentSessionMcpServer[] = [figma]
    const request = vi.fn(
      async (operation: AgentSessionMcpOperation): Promise<AgentSessionMcpResult> => {
        if (operation.action === 'signIn') {
          servers = [{ ...figma, status: 'needs-auth' }]
          return { status: 'ok', servers, signIn }
        }
        return { status: 'ok', servers }
      }
    )
    const { result } = renderHook(() => useAgentSessionMcpPanel(request, vi.fn()))
    await act(async () => {})
    await act(async () => result.current.run({ action: 'signIn', server: 'figma' }))

    servers = [figma]
    await act(async () => result.current.retry())
    expect(result.current.signIn).toEqual({ ...signIn, again: true })
  })

  it('is again when a read lands while the sign-in request waits for its reply', async () => {
    let servers: AgentSessionMcpServer[] = [figma]
    let reply: (result: AgentSessionMcpResult) => void = () => {}
    const request = vi.fn((operation: AgentSessionMcpOperation): Promise<AgentSessionMcpResult> =>
      operation.action === 'signIn'
        ? new Promise((resolve) => {
            reply = resolve
          })
        : Promise.resolve({ status: 'ok', servers })
    )
    const { result } = renderHook(() => useAgentSessionMcpPanel(request, vi.fn()))
    await act(async () => {})
    let signingIn: Promise<void> = Promise.resolve()
    await act(async () => {
      signingIn = result.current.run({ action: 'signIn', server: 'figma' })
    })

    servers = [{ ...figma, status: 'needs-auth' }]
    await act(async () => result.current.retry())
    reply({ status: 'ok', servers, signIn })
    await act(async () => signingIn)

    servers = [figma]
    await act(async () => result.current.retry())
    expect(result.current.signIn).toEqual({ ...signIn, again: true })
  })

  it('ends an ordinary sign-in once its server connects', async () => {
    let servers: AgentSessionMcpServer[] = [{ ...figma, status: 'needs-auth' }]
    const request = vi.fn(
      async (operation: AgentSessionMcpOperation): Promise<AgentSessionMcpResult> =>
        operation.action === 'signIn'
          ? { status: 'ok', servers, signIn }
          : { status: 'ok', servers }
    )
    const { result } = renderHook(() => useAgentSessionMcpPanel(request, vi.fn()))
    await act(async () => {})
    await act(async () => result.current.run({ action: 'signIn', server: 'figma' }))
    expect(result.current.signIn).toEqual(signIn)

    servers = [figma]
    await act(async () => result.current.retry())
    expect(result.current.signIn).toBeNull()
  })
})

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

describe('signing in again to a connected server', () => {
  afterEach(cleanup)

  it('stays in progress across a status read until Done reconnects the server', async () => {
    const signIn = {
      server: 'figma',
      url: 'https://example.com/oauth',
      finish: 'callback'
    } as const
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
})

import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat/native-chat-types'
import { botSetupSteps } from './bot-setup-steps'
import type { AgentSessionFailureFact } from '../agent-session/failures/agent-session-failure'

const retry: NativeChatMessage = {
  id: 'retry',
  role: 'system',
  blocks: [
    {
      type: 'text',
      text: 'Claude Code is retrying: Connection error. (attempt 3 of 10)',
      tone: 'warning'
    }
  ],
  timestamp: 2,
  source: 'transcript'
}
const read: NativeChatMessage = {
  id: 'read',
  role: 'assistant',
  blocks: [{ type: 'tool-call', name: 'Bash', input: { command: 'gh pr list' } }],
  timestamp: 3,
  source: 'transcript'
}

describe('botSetupSteps', () => {
  it('shows the agent’s retry line while it is the latest, not once the turn moved on', () => {
    expect(botSetupSteps({ turn: [retry], ended: false, agentReady: true, refused: null })).toEqual(
      {
        start: { state: 'done' },
        reply: {
          state: 'running',
          detail: 'Claude Code is retrying: Connection error. (attempt 3 of 10)'
        }
      }
    )
    expect(
      botSetupSteps({ turn: [retry, read], ended: false, agentReady: true, refused: null })
    ).toEqual({ start: { state: 'done' }, reply: { state: 'running' } })
  })

  it('fails the first message with the turn’s last problem line when it ended without a word', () => {
    expect(
      botSetupSteps({ turn: [retry, read], ended: true, agentReady: true, refused: null })
    ).toEqual({
      start: { state: 'done' },
      reply: {
        state: 'failed',
        detail: 'Claude Code is retrying: Connection error. (attempt 3 of 10)'
      }
    })
  })

  it('fails the agent’s start with the host’s reason when the kickoff was refused', () => {
    expect(
      botSetupSteps({
        turn: [],
        ended: true,
        agentReady: false,
        refused: { reason: 'Claude Code is not signed in.' }
      })
    ).toEqual({
      start: { state: 'failed', detail: 'Claude Code is not signed in.' },
      reply: { state: 'pending' }
    })
  })

  it('keeps what Claude printed before it stopped for the failed start’s Details', () => {
    const stopped: NativeChatMessage = {
      id: 'stopped',
      role: 'system',
      blocks: [
        {
          type: 'text',
          text: 'Claude stopped before it finished starting. Send your message to try again.',
          failure: {
            kind: 'providerStartFailed',
            detail: { text: 'exit code 1\nError: Invalid MCP configuration', audience: 'log' }
          }
        }
      ],
      timestamp: 2,
      source: 'transcript'
    }
    expect(
      botSetupSteps({ turn: [stopped], ended: true, agentReady: false, refused: null }).start
    ).toMatchObject({
      state: 'failed',
      detail: 'Claude stopped before it finished starting. Send your message to try again.',
      diagnostic: 'exit code 1\nError: Invalid MCP configuration',
      failureKind: 'providerStartFailed'
    })
  })

  it('carries the custom Command fact from a transcript row and from a refused kickoff', () => {
    const exited: NativeChatMessage = {
      id: 'exited',
      role: 'system',
      blocks: [
        {
          type: 'text',
          text: 'Claude\'s custom Command "cc" stopped before Claude started.',
          failure: { kind: 'agentCommandExited', agentCommand: 'cc' }
        }
      ],
      timestamp: 2,
      source: 'transcript'
    }
    const expected = {
      state: 'failed',
      failureKind: 'agentCommandExited',
      failure: { kind: 'agentCommandExited', agentCommand: 'cc' }
    }
    expect(
      botSetupSteps({ turn: [exited], ended: true, agentReady: false, refused: null }).start
    ).toMatchObject(expected)
    // As the journal stores a rejected kickoff: the whole fact, read again on the card.
    const rejection: AgentSessionFailureFact = {
      kind: 'agentCommandExited',
      agentCommand: 'cc',
      detail: { text: 'exit code 1\nclang: error', audience: 'log' }
    }
    expect(
      botSetupSteps({
        turn: [],
        ended: true,
        agentReady: false,
        refused: {
          reason: 'Claude stopped before it finished starting.',
          rejection
        }
      }).start
    ).toMatchObject({ ...expected, diagnostic: 'exit code 1\nclang: error' })
  })
})

import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { createOrcaSessionId } from '../../../agent-session/identity/orca-session-address'
import { nativeChatTurnBoundaries } from './native-chat-turn-boundaries'

function message(
  id: string,
  role: NativeChatMessage['role'],
  fields: Partial<NativeChatMessage> = {}
): NativeChatMessage {
  return { id, role, source: 'transcript', blocks: [], timestamp: 100, ...fields }
}

function automationRun(
  trigger: 'scheduled' | 'event' | 'manual'
): NativeChatMessage['automationRun'] {
  return {
    runId: 'run-1',
    automation: {
      id: 'automation-1',
      name: 'Nightly review',
      enabled: true,
      nextRunAt: 86400000,
      updatedAt: 0,
      dtstart: 0,
      rrule: 'FREQ=DAILY',
      workspaceId: null
    },
    trigger,
    instructionsLength: 0
  }
}

const noStatuses = { completedByTurn: {} }

describe('nativeChatTurnBoundaries', () => {
  it('keeps provenance on the actual opener and falls back for provider-opened turns', () => {
    const senderSessionId = createOrcaSessionId(() => '00000000-0000-4000-8000-000000000001')
    const messages = [
      message('manual', 'user'),
      message('manual-answer', 'assistant'),
      message('scheduled', 'user', { automationRun: automationRun('scheduled'), timestamp: 200 }),
      message('scheduled-answer', 'assistant'),
      message('mail', 'user', {
        timestamp: 300,
        from: {
          kind: 'agent',
          senders: [
            {
              party: {
                address: `orca_session_id:${senderSessionId}`,
                terminalHandle: null,
                orcaSessionId: senderSessionId
              },
              name: 'Research bot'
            }
          ],
          orchestration: {
            message: 'mail-notice',
            mailbox: 'mailbox',
            dispatchId: null,
            messages: []
          }
        }
      }),
      message('wake-answer', 'assistant'),
      message('later-steer', 'user', { automationRun: automationRun('event') })
    ]
    const turnKeys = [
      'manual',
      'manual',
      'scheduled',
      'scheduled',
      'mail',
      'provider-turn',
      'provider-turn'
    ]
    const boundaries = nativeChatTurnBoundaries(messages, turnKeys, {
      completedByTurn: { 'provider-turn': { startedAt: 400 } }
    })

    expect(boundaries.get('manual')).toMatchObject({
      kind: 'user',
      sourceKnown: true,
      startedAt: 100
    })
    expect(boundaries.get('scheduled')).toMatchObject({
      kind: 'automation',
      trigger: 'scheduled',
      name: 'Nightly review',
      startedAt: 200
    })
    expect(boundaries.get('mail')).toMatchObject({
      kind: 'agent-mail',
      name: 'Research bot',
      sessionId: senderSessionId,
      startedAt: 300
    })
    expect(boundaries.get('provider-turn')).toEqual({
      turnKey: 'provider-turn',
      kind: 'agent',
      sourceKnown: false,
      name: null,
      sessionId: null,
      trigger: null,
      startedAt: 400
    })
  })

  it('reads event and system provenance without inferring a scheduled wake', () => {
    const messages = [
      message('event', 'user', { automationRun: automationRun('event') }),
      message('system', 'user', { orcaNotice: 'bot-created' })
    ]
    const boundaries = nativeChatTurnBoundaries(messages, ['event', 'system'], noStatuses)
    expect(boundaries.get('event')).toMatchObject({ kind: 'automation', trigger: 'event' })
    expect(boundaries.get('system')).toMatchObject({
      kind: 'system',
      sourceKnown: true,
      trigger: null
    })
  })
})

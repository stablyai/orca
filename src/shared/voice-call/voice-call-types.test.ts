import { describe, expect, it } from 'vitest'
import {
  VOICE_CALL_MAX_MESSAGE_LENGTH,
  createVoiceCallRecord,
  formatVoiceCallDuration,
  formatVoiceTurnMessage,
  isTerminalVoiceCallStatus,
  transitionVoiceCall
} from './voice-call-types'

describe('voice-call-types', () => {
  it('creates inbound calls in ringing state and outbound calls in active state', () => {
    const inbound = createVoiceCallRecord({
      callId: 'call-in',
      direction: 'inbound',
      from: '  Engineering  ',
      message: 'Need approval on release.',
      now: 1000
    })
    expect(inbound.status).toBe('ringing')
    expect(inbound.from).toBe('Engineering')
    expect(inbound.answeredAt).toBeUndefined()

    const outbound = createVoiceCallRecord({
      callId: 'call-out',
      direction: 'outbound',
      from: 'Owner',
      now: 2000
    })
    expect(outbound.status).toBe('active')
    expect(outbound.answeredAt).toBe(2000)
  })

  it('clamps oversized opening messages and enforces state-machine invariants', () => {
    const longMessage = 'x'.repeat(VOICE_CALL_MAX_MESSAGE_LENGTH + 50)
    const ringing = createVoiceCallRecord({
      callId: 'call-1',
      direction: 'inbound',
      from: 'Bot',
      message: longMessage,
      now: 100
    })
    expect(ringing.message?.length).toBe(VOICE_CALL_MAX_MESSAGE_LENGTH)

    const accepted = transitionVoiceCall(ringing, { kind: 'accept' }, 200)
    expect(accepted?.status).toBe('active')
    expect(accepted?.answeredAt).toBe(200)

    // Cannot accept or decline an already active call.
    expect(transitionVoiceCall(accepted!, { kind: 'accept' }, 300)).toBeNull()
    expect(transitionVoiceCall(accepted!, { kind: 'decline' }, 300)).toBeNull()

    const ended = transitionVoiceCall(accepted!, { kind: 'end', reason: 'done' }, 400)
    expect(ended?.status).toBe('ended')
    expect(ended?.endReason).toBe('done')
    expect(isTerminalVoiceCallStatus(ended!.status)).toBe(true)

    // Terminal states cannot transition again.
    expect(transitionVoiceCall(ended!, { kind: 'end' }, 500)).toBeNull()
  })

  it('supports declining a ringing call', () => {
    const ringing = createVoiceCallRecord({
      callId: 'call-2',
      direction: 'inbound',
      from: 'Bot',
      now: 100
    })
    const declined = transitionVoiceCall(ringing, { kind: 'decline', reason: 'busy' }, 150)
    expect(declined?.status).toBe('declined')
    expect(declined?.endReason).toBe('busy')
    expect(declined?.endedAt).toBe(150)
    expect(isTerminalVoiceCallStatus(declined!.status)).toBe(true)
  })

  it('formats voice turn messages and call durations', () => {
    expect(formatVoiceTurnMessage('  hello world  ')).toBe('[Voice] hello world')
    expect(formatVoiceTurnMessage('hello world', false)).toBe('hello world')
    expect(formatVoiceTurnMessage('   ')).toBe('')

    expect(formatVoiceCallDuration(-100)).toBe('00:00')
    expect(formatVoiceCallDuration(65_000)).toBe('01:05')
    expect(formatVoiceCallDuration(3_725_000)).toBe('1:02:05')
  })
})

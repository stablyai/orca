import { describe, expect, it } from 'vitest'
import {
  pairedLabelParts,
  selfNamedSenderName,
  senderAddressName,
  UNNAMED_SENDER
} from './sender-address-name'

describe('senderAddressName', () => {
  it('returns null for unnamed local and paired-computer senders', () => {
    expect(senderAddressName(UNNAMED_SENDER)).toBeNull()
    expect(senderAddressName(`${UNNAMED_SENDER} on Build Box`)).toBeNull()
    expect(selfNamedSenderName(`${UNNAMED_SENDER} on Build Box`)).toBeNull()
  })

  it('preserves paired computer suffix for named scripts and Orca addresses', () => {
    expect(senderAddressName('qa-gate on Build Box')).toBe('qa-gate on Build Box')
    expect(selfNamedSenderName('qa-gate on Build Box')).toBe('qa-gate on Build Box')
    expect(senderAddressName('unknown-script on Build Box')).toBe('unknown-script on Build Box')
    expect(senderAddressName('dispatch:disp-42 on Build Box')).toBe('disp-42 on Build Box')
    expect(senderAddressName('orca_session_id:1234567890abcdef on Build Box')).toBe(
      '12345678 on Build Box'
    )
  })

  it('returns null from selfNamedSenderName for Orca-minted addresses', () => {
    expect(selfNamedSenderName('dispatch:disp-42 on Build Box')).toBeNull()
    expect(selfNamedSenderName('run:run-7 on Build Box')).toBeNull()
    expect(selfNamedSenderName('orca_session_id:1234567890abcdef on Build Box')).toBeNull()
    expect(selfNamedSenderName('term_abc on Build Box')).toBeNull()
  })

  it('splits paired label parts without splitting local addresses', () => {
    expect(pairedLabelParts('qa-gate on Build Box')).toEqual({
      own: 'qa-gate',
      suffix: ' on Build Box'
    })
    expect(pairedLabelParts('qa-gate')).toEqual({ own: 'qa-gate', suffix: '' })
  })
})

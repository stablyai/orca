import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat-types'
import { compareNativeChatTranscriptMessages } from './native-chat-transcript-projection'

const row = (id: string, role: NativeChatMessage['role']): NativeChatMessage => ({
  id,
  role,
  blocks: [{ type: 'text', text: id }],
  timestamp: 1798745528000,
  source: 'transcript'
})

describe('compareNativeChatTranscriptMessages timestamp tiebreak', () => {
  // Same-millisecond rows with no journal position or transcript order must not
  // let the id string decide: a Claude assistant id like
  // `claude:18db…:block%3Amsg_…` sorts before a user id like `orca:179828…`,
  // so the answer rendered above the question that triggered it (#86157).
  it('keeps a user row ahead of the assistant reply that shares its millisecond', () => {
    const user = row('orca:1798287123456', 'user')
    const assistant = row('claude:18db03:block%3Amsg_01HbraHq8vJYcWzT9xQpNrF2', 'assistant')
    expect(compareNativeChatTranscriptMessages(user, assistant)).toBeLessThan(0)
    expect(compareNativeChatTranscriptMessages(assistant, user)).toBeGreaterThan(0)
  })

  it('still keeps split reasoning before the answer row it shares an id with', () => {
    const answer = row('claude:18db03:block%3Amsg_01HbraHq8vJYcWzT9xQpNrF2', 'assistant')
    const reasoning: NativeChatMessage = {
      ...row(`${answer.id}:reasoning`, 'reasoning'),
      timestamp: answer.timestamp
    }
    expect(compareNativeChatTranscriptMessages(reasoning, answer)).toBeLessThan(0)
  })

  it('still orders distinct timestamps by time regardless of roles', () => {
    const earlier = row('z-later-role-first', 'assistant')
    const later: NativeChatMessage = { ...row('a-earlier', 'user'), timestamp: 1798745529000 }
    expect(compareNativeChatTranscriptMessages(earlier, later)).toBeLessThan(0)
  })

  it('keeps rows of the same role and millisecond ordered by id', () => {
    expect(compareNativeChatTranscriptMessages(row('a', 'user'), row('b', 'user'))).toBeLessThan(0)
    expect(
      compareNativeChatTranscriptMessages(row('a', 'assistant'), row('b', 'assistant'))
    ).toBeLessThan(0)
  })
})

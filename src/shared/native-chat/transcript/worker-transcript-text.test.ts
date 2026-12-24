import { describe, expect, it } from 'vitest'
import {
  AGENT_SESSION_REPLY_BOUNDARY_FRAME,
  AGENT_SESSION_REPLY_BOUNDARY_TEXT
} from '../../agent-session/journal/agent-session-reply-boundary'
import type { NativeChatMessage, NativeChatTextBlock } from '../native-chat-types'
import { formatWorkerTranscriptMessage } from './worker-transcript-text'

const replyBoundary: NativeChatTextBlock = {
  type: 'text',
  text: AGENT_SESSION_REPLY_BOUNDARY_TEXT,
  providerFrame: {
    ...AGENT_SESSION_REPLY_BOUNDARY_FRAME,
    payload: { head: '', byteLength: 0, digest: '', truncated: false }
  }
}
const row = { timestamp: null, source: 'transcript' } as const

describe('formatWorkerTranscriptMessage', () => {
  it('prints nothing for a reply-boundary row', () => {
    const message: NativeChatMessage = {
      id: 'b1',
      role: 'system',
      blocks: [replyBoundary],
      ...row
    }
    expect(formatWorkerTranscriptMessage(message)).toBeNull()
  })

  it('drops wordless frame blocks but keeps the rest of the row', () => {
    const message: NativeChatMessage = {
      id: 's1',
      role: 'system',
      blocks: [replyBoundary, { type: 'text', text: 'Context compacted.' }],
      ...row
    }
    expect(formatWorkerTranscriptMessage(message)).toBe('[system] Context compacted.')
  })
})

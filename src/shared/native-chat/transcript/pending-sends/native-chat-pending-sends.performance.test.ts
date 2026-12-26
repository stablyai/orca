import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { visibleNativeChatPendingSends } from './native-chat-pending-sends'

// #57974 indexed every older turn whenever the transcript changed with a pending send.
it.each([100, 1000])(
  'matches an echo without revisiting the %i rows before its boundary',
  (size) => {
    let earlierReads = 0
    const prompt = (id: string): NativeChatMessage => ({
      id,
      role: 'user',
      source: 'transcript',
      timestamp: null,
      blocks: [{ type: 'text', text: 'again' }]
    })
    const older = Array.from({ length: size }, (_, index) => ({
      ...prompt(String(index)),
      get id() {
        earlierReads++
        return String(index)
      }
    }))
    const messages = [...older, prompt('last'), prompt('echo')]
    const send = { id: 'pending', text: 'again', sentAt: 0, afterMessageId: 'last' }

    expect(visibleNativeChatPendingSends([send], messages.slice(0, -1))).toEqual([send])
    expect(visibleNativeChatPendingSends([send], messages)).toEqual([])
    expect(earlierReads).toBe(0)
  }
)

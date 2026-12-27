import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { projectStructuredItemsToNativeChat } from './structured-agent-session-projection'
import { createStructuredAgentSessionMessageProjection } from './structured-agent-session-message-stream'
import { noteRevisedInPlace } from './revised-in-place-lists'

// #70533 reverted restart display because each update revisited the history.
it('projects only the appended reply and its revisions after a restart', () => {
  for (const size of [300, 3000, 30000]) {
    let visited = 0
    const stream = createStructuredAgentSessionMessageProjection((items) => {
      visited += items.length
      return projectStructuredItemsToNativeChat(items)
    })
    const stable: never[] = []
    const message = (sequence: number): AgentJournalRenderItem => ({
      itemId: String(sequence),
      sequence,
      observedAt: sequence,
      revision: 1,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Reply' }] }
    })
    const items = Array.from({ length: size }, (_, i) => message(i + 1))
    items[size - 1] = {
      ...message(size),
      body: {
        kind: 'message',
        role: 'user',
        origin: 'restart-continuation',
        blocks: [{ type: 'text', text: 'Resume' }]
      }
    }
    expect(stream(items, stable, stable).at(-1)?.restartContinuation).toBe(true)
    expect(visited).toBe(size)
    visited = 0
    const appended = [...items, message(size + 1)]
    stream(appended, stable, stable)
    expect(visited).toBe(1)
    visited = 0
    const edited = [...items, { ...message(size + 1), revision: 2 }]
    noteRevisedInPlace(edited, appended, [size])
    stream(edited, stable, stable)
    expect(visited).toBe(2)
  }
})

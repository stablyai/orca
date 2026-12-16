import { expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { AGENT_SESSION_RESTART_CONTINUATION_MESSAGE } from '../lifecycle/stopping/agent-session-restart-continuation'
import { createNativeChatDisplayProjection } from '../../native-chat/transcript/messages/structured-agent-question-projection'
import * as runs from '../../native-chat/transcript/notices/native-chat-provider-retry-runs'
import { createStructuredAgentSessionMessageProjection } from './structured-agent-session-message-stream'
import { projectStructuredItemToNativeChat } from './structured-agent-session-projection'
import type { NativeChatMessage } from '../../native-chat/native-chat-types'

// #70533 reverted #69447 because each structural update walked the full transcript.
it('projects only changed rows and folds restarts in the existing single delivery pass', () => {
  const collapse = runs.collapseProviderRetryRuns
  let visits = 0
  let builds = 0
  const observer = vi
    .spyOn(runs, 'collapseProviderRetryRuns')
    .mockImplementation((rows, boundaries) => {
      builds++
      const input = new Proxy(rows, {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) {
            visits++
          }
          return Reflect.get(target, key, receiver)
        }
      })
      const result = collapse(input, boundaries)
      expect(result.rows).toBe(input)
      return { ...result, rows }
    })
  try {
    for (const size of [300, 3000, 30000]) {
      let projected = 0
      const display = createNativeChatDisplayProjection(projectStructuredItemToNativeChat)
      const stream = createStructuredAgentSessionMessageProjection((items) => {
        projected += items.length
        return display.messages(items)
      }, display.messageFor)
      const stable: never[] = []
      const message = (sequence: number, text: string): AgentJournalRenderItem => ({
        itemId: String(sequence),
        sequence,
        observedAt: sequence,
        revision: 1,
        body: {
          kind: 'message',
          role: sequence % 2 ? 'assistant' : 'user',
          blocks: [{ type: 'text', text }]
        }
      })
      let items = Array.from({ length: size }, (_, i) => message(i, 'ordinary'))
      const ordinary = items
      const initial = stream(items, stable, stable)
      function check(input: AgentJournalRenderItem[], expected: number[], submissions = stable) {
        projected = builds = visits = 0
        const output = stream(input, stable, submissions)
        expect([projected, builds, visits]).toEqual(expected)
        expect(output[0]).toBe(initial[0])
        return output
      }
      items = [...items, message(size, 'next')]
      const appended = check(items, [1, 0, 0])
      items = items.with(size - 1, { ...message(size - 1, 'revised'), revision: 2 })
      const revised = check(items, [2, 0, 0])
      expect(revised[size]).toBe(appended[size])
      items = [
        ...items,
        {
          ...message(size + 1, ''),
          itemId: 'orca:start-failure%3Aone',
          body: { kind: 'status', tone: 'error', text: 'Failed.' }
        }
      ]
      check(items, [1, 0, 0])
      check(items, [size + 2, 1, size + 2], [])
      const instruction = message(size + 2, AGENT_SESSION_RESTART_CONTINUATION_MESSAGE)
      const note: AgentJournalRenderItem = {
        ...message(size + 3, ''),
        itemId: 'orca:restart-continuation%3As%3A7',
        body: { kind: 'status', tone: 'notice', text: 'Continued.' }
      }
      const folded = check([...items, instruction, note], [size + 4, 1, size + 4], [])
      expect(folded).toHaveLength(size + 3)
      expect(folded.at(-1)?.restartArtifact).toBe('instruction')
      const reply = message(size + 5, 'Resumed.')
      const completed: AgentJournalRenderItem = {
        ...message(size + 6, ''),
        body: {
          kind: 'turn',
          turnId: 'resumed',
          state: 'completed',
          userItemId: instruction.itemId
        }
      }
      const failure = (sequence: number): AgentJournalRenderItem => ({
        ...message(sequence, ''),
        itemId: `orca:start-failure%3Ageneration-${sequence}`,
        body: { kind: 'status', tone: 'error', text: 'Attach failed.' }
      })
      let history = [...ordinary, instruction, note, reply, completed]
      const prior = stream(history, stable, stable)[size]
      expect(prior?.blocks).toEqual([
        {
          type: 'text',
          tone: 'notice',
          text: 'Orca asked the agent to continue after the restart.'
        }
      ])
      for (const offset of [7, 8, 9]) {
        const attach = failure(size + offset)
        history = [...history, attach]
        const rows = check(history, [1, 0, 0])
        expect(rows[size]).toBe(prior)
        expect(rows.at(-1)).toMatchObject({
          id: attach.itemId,
          blocks: [{ type: 'text', tone: 'error', text: 'Attach failed.' }],
          journalPosition: { sequence: attach.sequence, index: 0 }
        })
      }
      const fresh = createStructuredAgentSessionMessageProjection(
        display.messages,
        display.messageFor
      )
      expect(stream(history, stable, stable).slice(size)).toEqual(
        fresh(history, stable, stable).slice(size)
      )
      const attach = failure(size + 7)
      const refusal: AgentJournalRenderItem = {
        ...note,
        sequence: size + 5,
        body: { kind: 'status', tone: 'error', text: 'Refused.' }
      }
      const firstFailure = failure(size + 4)
      for (const evidence of [
        [note],
        [reply],
        [firstFailure],
        [refusal],
        [firstFailure, refusal],
        []
      ]) {
        const before = [ordinary[0]!, instruction, ...evidence]
        stream(before, stable, stable)
        const batch = evidence.length ? [attach] : [reply, attach]
        const result = check([...before, ...batch], [batch.length, 0, 0])
        expect(result.at(-1)?.id).toBe(attach.itemId)
      }
      const retry = (id: string, agentId?: string): NativeChatMessage => ({
        id,
        agentId,
        role: 'system',
        timestamp: null,
        source: 'transcript',
        blocks: [{ type: 'text', text: 'Retrying', failure: { kind: 'providerRetrying' } }]
      })
      const mixed = collapse([
        retry('a'),
        retry('child', 'child'),
        retry('b'),
        display.messageFor(instruction)!,
        retry('c'),
        display.messageFor(note)!
      ])
      expect(mixed.rows.map((row) => row.id)).toEqual(['child', 'b', folded.at(-1)?.id, 'c'])
    }
  } finally {
    observer.mockRestore()
  }
})

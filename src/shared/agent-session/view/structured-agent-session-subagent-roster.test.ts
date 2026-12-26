import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import {
  foldStructuredAgentSubagentRoster,
  NO_STRUCTURED_AGENT_SUBAGENT_ROSTER
} from './structured-agent-session-subagent-roster'

function messageItem(
  itemId: string,
  revision: number,
  sequence: number,
  blocks: Extract<AgentJournalRenderItem['body'], { kind: 'message' }>['blocks']
): AgentJournalRenderItem {
  return {
    itemId,
    revision,
    sequence,
    observedAt: 1_000 + sequence,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks
    }
  }
}

describe('foldStructuredAgentSubagentRoster', () => {
  it('discards held subagents when a newer revision of their source row removes all subagent blocks', () => {
    const initial = foldStructuredAgentSubagentRoster(NO_STRUCTURED_AGENT_SUBAGENT_ROSTER, [
      messageItem('msg-1', 1, 1, [
        {
          type: 'subagent',
          id: 'agent-1',
          groupId: 'group-1',
          label: 'Researcher',
          state: 'working'
        }
      ])
    ])
    expect(initial.has('agent-1')).toBe(true)

    const revised = foldStructuredAgentSubagentRoster(initial, [
      messageItem('msg-1', 2, 1, [{ type: 'text', text: 'Done without subagents' }])
    ])
    expect(revised.has('agent-1')).toBe(false)
    expect(revised.size).toBe(0)
  })

  it('discards held subagents when a newer revision empties a subagent-group block', () => {
    const initial = foldStructuredAgentSubagentRoster(NO_STRUCTURED_AGENT_SUBAGENT_ROSTER, [
      messageItem('msg-1', 1, 1, [
        {
          type: 'subagent-group',
          groupId: 'group-1',
          agents: [
            { id: 'agent-1', label: 'Worker A', state: 'working' },
            { id: 'agent-2', label: 'Worker B', state: 'working' }
          ]
        }
      ])
    ])
    expect([...initial.keys()]).toEqual(['agent-1', 'agent-2'])

    const revised = foldStructuredAgentSubagentRoster(initial, [
      messageItem('msg-1', 2, 1, [{ type: 'subagent-group', groupId: 'group-1', agents: [] }])
    ])
    expect(revised.size).toBe(0)
  })

  it('preserves held subagents on stale or same revisions and retains unaffected rows', () => {
    const initial = foldStructuredAgentSubagentRoster(NO_STRUCTURED_AGENT_SUBAGENT_ROSTER, [
      messageItem('msg-1', 2, 1, [
        {
          type: 'subagent',
          id: 'agent-1',
          groupId: 'group-1',
          label: 'Worker A',
          state: 'working'
        }
      ]),
      messageItem('msg-2', 1, 2, [
        {
          type: 'subagent',
          id: 'agent-2',
          groupId: 'group-2',
          label: 'Worker B',
          state: 'working'
        }
      ])
    ])

    const stale = foldStructuredAgentSubagentRoster(initial, [
      messageItem('msg-1', 2, 1, [{ type: 'text', text: 'same revision' }]),
      messageItem('msg-1', 1, 1, [{ type: 'text', text: 'older revision' }])
    ])
    expect(stale).toBe(initial)

    const partial = foldStructuredAgentSubagentRoster(initial, [
      messageItem('msg-1', 3, 1, [{ type: 'text', text: 'cleared' }])
    ])
    expect(partial.has('agent-1')).toBe(false)
    expect(partial.get('agent-2')?.entry.label).toBe('Worker B')
  })
})

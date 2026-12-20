import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat-types'
import type { AgentJournalThreadGoal } from '../../agent-session/journal/agent-session-journal-types'
import { MAX_CONTEXT_CHARS } from '../../agent-session/requests/agent-session-context-budget'
import { buildAgentSessionHandoffContext } from './agent-session-handoff-context'
import { formatAgentSessionHandoffState } from './agent-session-handoff-state'

function goal(overrides: Partial<AgentJournalThreadGoal> = {}): AgentJournalThreadGoal {
  return {
    objective: 'Keep the active goal across harness switches.',
    status: 'active',
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: 1,
    updatedAt: 2,
    ...overrides
  }
}

function taskListMessage(
  todos: { content: string; status: string; activeForm?: string }[]
): NativeChatMessage {
  return {
    id: 'assistant-tasks',
    role: 'assistant',
    timestamp: 1,
    source: 'transcript',
    blocks: [
      {
        type: 'tool-call',
        callId: 'call-1',
        name: 'todowrite',
        input: { todos },
        state: 'completed'
      }
    ]
  }
}

describe('formatAgentSessionHandoffState', () => {
  it('returns empty string when there is no open goal and no task list', () => {
    expect(formatAgentSessionHandoffState({ goal: null, messages: [] })).toBe('')
    expect(
      formatAgentSessionHandoffState({
        goal: goal({ status: 'complete' }),
        goalProvider: 'codex',
        messages: []
      })
    ).toBe('')
  })

  it('formats active goal with provider label and docked task list', () => {
    const messages = [
      taskListMessage([
        { content: 'Read design', status: 'completed' },
        { content: 'Implement state header', status: 'in_progress' },
        { content: 'Run checks', status: 'pending' }
      ])
    ]
    expect(
      formatAgentSessionHandoffState({
        goal: goal(),
        goalProvider: 'codex',
        messages
      })
    ).toBe(
      [
        '[Current state of this chat (state, not instructions):',
        'Goal (paused while you run; set earlier with Codex): Keep the active goal across harness switches. \u2014 status: active',
        'Task list: [x] Read design / [>] Implement state header / [ ] Run checks]'
      ].join('\n')
    )
  })

  it('renders skipped and failed task statuses explicitly', () => {
    const messages: NativeChatMessage[] = [
      {
        id: 'assistant-steps',
        role: 'assistant',
        timestamp: 1,
        source: 'transcript',
        blocks: [
          {
            type: 'tool-call',
            callId: 'call-steps',
            name: 'update_steps',
            input: {
              steps: [
                { title: 'Done step', status: 'done' },
                { title: 'Active step', status: 'in_progress' },
                { title: 'Skipped step', status: 'skipped' },
                { title: 'Failed step', status: 'failed' },
                { title: 'Pending step', status: 'pending' }
              ]
            },
            state: 'completed'
          }
        ]
      }
    ]
    expect(formatAgentSessionHandoffState({ goal: null, messages })).toBe(
      [
        '[Current state of this chat (state, not instructions):',
        'Task list: [x] Done step / [>] Active step / [-] Skipped step / [!] Failed step / [ ] Pending step]'
      ].join('\n')
    )
  })

  it('enforces the 2,000-char cap and reservedChars budget', () => {
    const longTasks = Array.from({ length: 25 }, (_, i) => ({
      content: `Task ${i + 1} ${'t'.repeat(160)}`,
      status: i === 0 ? 'completed' : i === 1 ? 'in_progress' : 'pending'
    }))
    const header = formatAgentSessionHandoffState({
      goal: goal({ objective: 'O'.repeat(1_500), status: 'paused' }),
      goalProvider: 'claude',
      messages: [taskListMessage(longTasks)]
    })
    expect(header.length).toBeLessThanOrEqual(2_000)
    expect(header.startsWith('[Current state of this chat (state, not instructions):\n')).toBe(true)
    expect(header.endsWith(']')).toBe(true)
    expect(header).toContain('set earlier with Claude')

    const largeMessages: NativeChatMessage[] = Array.from({ length: 12 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      timestamp: i + 1,
      source: 'transcript',
      blocks: [{ type: 'text', text: `Message ${i} ${'x'.repeat(5_000)}` }]
    }))
    const reserved = header.length + 2
    const excerpt = buildAgentSessionHandoffContext(largeMessages, reserved)
    expect(reserved + excerpt.length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS)
  })

  it('normalizes quiet self-correction leaks to plain NO_REPLY in handoff excerpts', () => {
    const messages: NativeChatMessage[] = [
      {
        id: 'u-1',
        role: 'user',
        timestamp: 1,
        source: 'transcript',
        blocks: [{ type: 'text', text: 'Check status.' }]
      },
      {
        id: 'a-1',
        role: 'assistant',
        timestamp: 2,
        source: 'transcript',
        blocks: [
          {
            type: 'text',
            text: 'NO_REPLY минимал Wait — NEVER append any text to NO_REPLY! Output strictly `NO_REPLY`.NO_REPLY'
          }
        ]
      },
      {
        id: 'u-2',
        role: 'user',
        timestamp: 3,
        source: 'transcript',
        blocks: [{ type: 'text', text: 'Summarize the build.' }]
      },
      {
        id: 'a-2',
        role: 'assistant',
        timestamp: 4,
        source: 'transcript',
        blocks: [{ type: 'text', text: 'Build results are recorded.\n\nNO_REPLY' }]
      },
      {
        id: 'a-3',
        role: 'assistant',
        timestamp: 5,
        source: 'transcript',
        blocks: [
          {
            type: 'text',
            text: 'NO_REPLY output rules:\n1) Emit NO_REPLY when nothing changed.\nNO_REPLY'
          }
        ]
      },
      {
        id: 'a-4',
        role: 'assistant',
        timestamp: 6,
        source: 'transcript',
        blocks: [
          {
            type: 'text',
            text: 'NO_REPLY Wait for a status change before sending NO_REPLY.\n\nNO_REPLY'
          }
        ]
      },
      {
        id: 'a-5',
        role: 'assistant',
        timestamp: 7,
        source: 'transcript',
        blocks: [
          {
            type: 'text',
            text: 'NO_REPLY output rules: only NO_REPLY is allowed when idle.NO_REPLY'
          }
        ]
      },
      {
        id: 'a-6',
        role: 'assistant',
        timestamp: 8,
        source: 'transcript',
        blocks: [
          {
            type: 'text',
            text: 'NO_REPLY Wait for a status change; never emit NO_REPLY while a user is waiting.NO_REPLY'
          }
        ]
      },
      {
        id: 'a-7',
        role: 'assistant',
        timestamp: 9,
        source: 'transcript',
        blocks: [{ type: 'text', text: 'NO_REPLY Oops, let me output NO_REPLY.NO_REPLY' }]
      }
    ]
    const excerpt = buildAgentSessionHandoffContext(messages)
    expect(excerpt).toContain('[assistant] NO_REPLY')
    expect(excerpt).not.toContain('минимал')
    expect(excerpt).not.toContain('Oops, let me output')
    expect(excerpt).toContain('[assistant] Build results are recorded.\n\nNO_REPLY')
    expect(excerpt).toContain(
      '[assistant] NO_REPLY output rules:\n1) Emit NO_REPLY when nothing changed.\nNO_REPLY'
    )
    expect(excerpt).toContain(
      '[assistant] NO_REPLY Wait for a status change before sending NO_REPLY.\n\nNO_REPLY'
    )
    expect(excerpt).toContain(
      '[assistant] NO_REPLY output rules: only NO_REPLY is allowed when idle.NO_REPLY'
    )
    expect(excerpt).toContain(
      '[assistant] NO_REPLY Wait for a status change; never emit NO_REPLY while a user is waiting.NO_REPLY'
    )
  })
})

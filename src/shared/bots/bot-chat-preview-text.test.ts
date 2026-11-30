import { describe, expect, it } from 'vitest'
import { BOT_CREATED_STATUS_LABEL } from '../bot-created-kickoff'
import { isAgentSessionLastTurn } from '../agent-session/lifecycle/records/agent-session-last-turn'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import { projectStructuredAgentSessionStatusSummary } from '../agent-session/view/structured-agent-session-projection'
import { botChatRowPreview } from './bot-chat-preview-text'

const label = BOT_CREATED_STATUS_LABEL

function userTurn(origin?: 'bot-created'): AgentJournalRenderItem {
  const item: AgentJournalRenderItem = {
    itemId: 'u1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: origin ? 'Orca: you were just created.' : label }],
      ...(origin ? { origin } : {})
    }
  }
  return item
}

describe('botChatRowPreview', () => {
  it('shows the last reply over the last ask', () => {
    expect(
      botChatRowPreview({
        home: false,
        lastAsked: 'Fix the build',
        lastSaid: '**Done**',
        lastAskedKickoff: false
      })
    ).toBe('Done')
  })

  it('drops the setup label from a Home a reset replaced', () => {
    expect(
      botChatRowPreview({ home: false, lastAsked: label, lastSaid: null, lastAskedKickoff: true })
    ).toBe('')
  })

  it('keeps the setup label on the current Home', () => {
    expect(
      botChatRowPreview({ home: true, lastAsked: label, lastSaid: null, lastAskedKickoff: true })
    ).toBe(label)
  })

  it('keeps the same words typed by a person, or saved before records said where they came from', () => {
    expect(
      botChatRowPreview({ home: false, lastAsked: label, lastSaid: null, lastAskedKickoff: false })
    ).toBe(label)
  })

  it("still shows a replaced Home's reply", () => {
    expect(
      botChatRowPreview({
        home: false,
        lastAsked: label,
        lastSaid: 'Hi there',
        lastAskedKickoff: true
      })
    ).toBe('Hi there')
  })
})

describe('kickoff provenance', () => {
  it("marks only Orca's kickoff, not the same words typed by a person", () => {
    const kickoff = projectStructuredAgentSessionStatusSummary([userTurn('bot-created')])
    const typed = projectStructuredAgentSessionStatusSummary([userTurn()])
    expect([kickoff.latestPrompt, kickoff.latestPromptOrigin]).toEqual([label, 'bot-created'])
    expect([typed.latestPrompt, typed.latestPromptOrigin]).toEqual([label, undefined])
  })

  it('survives a reload: a saved turn keeps where its prompt came from', () => {
    const saved = JSON.parse(
      JSON.stringify({ state: 'settled', at: 5, prompt: label, promptOrigin: 'bot-created' })
    )
    expect(isAgentSessionLastTurn(saved)).toBe(true)
    expect(isAgentSessionLastTurn({ ...saved, promptOrigin: 'someone-else' })).toBe(false)
    expect(isAgentSessionLastTurn({ state: 'settled', at: 5, prompt: label })).toBe(true)
  })
})

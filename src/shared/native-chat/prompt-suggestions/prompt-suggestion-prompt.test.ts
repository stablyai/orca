import { describe, expect, it } from 'vitest'
import {
  PROMPT_SUGGESTION_NO_PREDICTION,
  sanitizeSidecarPromptSuggestion
} from './prompt-suggestion-prompt'
import { isEligibleSidecarSuggestionTurn } from './prompt-suggestion-eligibility'
import type { AgentJournalMessageItem } from '../../agent-session/journal/agent-session-journal-types'

function userMsg(text: string, extra?: Partial<AgentJournalMessageItem>): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    ...extra
  }
}

describe('sanitizeSidecarPromptSuggestion', () => {
  it('unwraps reasoning tags, markdown fences, labels, bullets, and enclosing quotes', () => {
    expect(
      sanitizeSidecarPromptSuggestion(
        '<think>User just edited files without running tests.</think>\n```text\nSuggestion: "run the tests"\n```'
      )
    ).toBe('run the tests')
    expect(
      sanitizeSidecarPromptSuggestion('◁think▷checking state◁/think▷\n- “commit and push”')
    ).toBe('commit and push')
  })

  it('rejects unclosed reasoning tags, sentinels, JSON payloads, control chars, and echoes', () => {
    expect(sanitizeSidecarPromptSuggestion('<think>unfinished reasoning')).toBeNull()
    expect(sanitizeSidecarPromptSuggestion(PROMPT_SUGGESTION_NO_PREDICTION)).toBeNull()
    expect(sanitizeSidecarPromptSuggestion('"NO_PREDICTION"')).toBeNull()
    expect(sanitizeSidecarPromptSuggestion('{"suggestion":"run tests"}')).toBeNull()
    expect(sanitizeSidecarPromptSuggestion('...')).toBeNull()
    expect(sanitizeSidecarPromptSuggestion('run \u001b[31mtests')).toBeNull()
    expect(sanitizeSidecarPromptSuggestion('Delegated task completed for worker-1')).toBeNull()
    expect(sanitizeSidecarPromptSuggestion('Update on pull request #42: checks passed')).toBeNull()
    expect(
      sanitizeSidecarPromptSuggestion('Run the tests', { lastUserPrompt: 'run the tests' })
    ).toBeNull()
  })

  it('rejects overly long rambles', () => {
    const longRamble = Array.from({ length: 35 }, () => 'word').join(' ')
    expect(sanitizeSidecarPromptSuggestion(longRamble)).toBeNull()
  })
})

describe('isEligibleSidecarSuggestionTurn', () => {
  const completedTurn = { turnId: 't1', state: 'completed' as const }

  it('allows cleanly completed human turns and rejects native, steered, slash, mail, missing-user, and pending turns', () => {
    expect(
      isEligibleSidecarSuggestionTurn({
        provider: 'antigravity',
        turn: completedTurn,
        userMessage: userMsg('implement step 1'),
        hasPendingInteraction: false,
        hasRunningBackgroundWork: false
      })
    ).toBe(true)

    expect(
      isEligibleSidecarSuggestionTurn({
        provider: 'claude',
        turn: completedTurn,
        userMessage: userMsg('implement step 1'),
        hasPendingInteraction: false,
        hasRunningBackgroundWork: false
      })
    ).toBe(false)

    expect(
      isEligibleSidecarSuggestionTurn({
        provider: 'antigravity',
        turn: { turnId: 't1', state: 'completed', steered: true },
        userMessage: userMsg('implement step 1'),
        hasPendingInteraction: false,
        hasRunningBackgroundWork: false
      })
    ).toBe(false)

    expect(
      isEligibleSidecarSuggestionTurn({
        provider: 'antigravity',
        turn: completedTurn,
        userMessage: null,
        hasPendingInteraction: false,
        hasRunningBackgroundWork: false
      })
    ).toBe(false)

    expect(
      isEligibleSidecarSuggestionTurn({
        provider: 'antigravity',
        turn: completedTurn,
        userMessage: userMsg('/compact'),
        hasPendingInteraction: false,
        hasRunningBackgroundWork: false
      })
    ).toBe(false)

    expect(
      isEligibleSidecarSuggestionTurn({
        provider: 'antigravity',
        turn: completedTurn,
        userMessage: userMsg('check build', {
          from: { kind: 'agent', senders: [], orchestration: null }
        }),
        hasPendingInteraction: false,
        hasRunningBackgroundWork: false
      })
    ).toBe(false)

    expect(
      isEligibleSidecarSuggestionTurn({
        provider: 'antigravity',
        turn: completedTurn,
        userMessage: userMsg('implement step 1'),
        hasPendingInteraction: true,
        hasRunningBackgroundWork: false
      })
    ).toBe(false)
  })
})

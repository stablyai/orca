import { describe, expect, it } from 'vitest'
import {
  PROMPT_SUGGESTION_NO_PREDICTION,
  sanitizeSidecarPromptSuggestion
} from './prompt-suggestion-prompt'
import { isEligibleSidecarSuggestionTurn } from './prompt-suggestion-eligibility'
import type { AgentJournalMessageItem } from '../../agent-session/journal/agent-session-journal-types'

const userMsg = (
  text: string,
  extra?: Partial<AgentJournalMessageItem>
): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }],
  ...extra
})

describe('sanitizeSidecarPromptSuggestion', () => {
  it('unwraps reasoning tags, markdown fences, labels, bullets, and enclosing quotes', () => {
    for (const [input, expected] of [
      [
        '<think>User just edited files without running tests.</think>\n```text\nSuggestion: "run the tests"\n```',
        'run the tests'
      ],
      ['◁think▷checking state◁/think▷\n- “commit and push”', 'commit and push'],
      ['````text\nrun tests\n````', 'run tests'],
      ['`npm test` then `git status`', '`npm test` then `git status`'],
      ['[skip ci] commit changes', '[skip ci] commit changes']
    ] as const) {
      expect(sanitizeSidecarPromptSuggestion(input)).toBe(expected)
    }
  })

  it('rejects malformed tags/fences, sentinels, JSON payloads, control chars, and echoes', () => {
    for (const bad of [
      '<think>unfinished reasoning',
      '<think>a <think>b</think>leak</think>run tests',
      '````text\nrun tests\n```',
      PROMPT_SUGGESTION_NO_PREDICTION,
      '``NO_PREDICTION``',
      '""NO_PREDICTION""',
      '{"suggestion":"run tests"}',
      '{"suggestion":"run tests"',
      '["run tests"',
      '...',
      'run \u001b[31mtests',
      'Delegated task completed for worker-1',
      'Update on pull request #42: checks passed',
      Array.from({ length: 35 }, () => 'word').join(' ')
    ]) {
      expect(sanitizeSidecarPromptSuggestion(bad)).toBeNull()
    }
    expect(
      sanitizeSidecarPromptSuggestion('Run the tests', { lastUserPrompt: 'run the tests' })
    ).toBeNull()
    expect(
      sanitizeSidecarPromptSuggestion('Suggestion: `run tests`', { lastUserPrompt: '`run tests`' })
    ).toBeNull()
  })
})

describe('isEligibleSidecarSuggestionTurn', () => {
  const base = {
    provider: 'antigravity',
    turn: { turnId: 't1', state: 'completed' as const },
    userMessage: userMsg('implement step 1'),
    hasPendingInteraction: false,
    hasRunningBackgroundWork: false
  }

  it('allows cleanly completed human turns and rejects native, steered, slash, mail, missing-user, and pending turns', () => {
    expect(isEligibleSidecarSuggestionTurn(base)).toBe(true)
    expect(isEligibleSidecarSuggestionTurn({ ...base, provider: 'claude' })).toBe(false)
    expect(
      isEligibleSidecarSuggestionTurn({ ...base, turn: { ...base.turn, steered: true } })
    ).toBe(false)
    expect(isEligibleSidecarSuggestionTurn({ ...base, userMessage: null })).toBe(false)
    expect(isEligibleSidecarSuggestionTurn({ ...base, userMessage: userMsg('/compact') })).toBe(
      false
    )
    expect(
      isEligibleSidecarSuggestionTurn({
        ...base,
        userMessage: userMsg('check build', {
          from: { kind: 'agent', senders: [], orchestration: null }
        })
      })
    ).toBe(false)
    expect(isEligibleSidecarSuggestionTurn({ ...base, hasPendingInteraction: true })).toBe(false)
  })
})

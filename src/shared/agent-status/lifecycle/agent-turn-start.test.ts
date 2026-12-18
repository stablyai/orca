import { expect, it } from 'vitest'
import { resolveTurnStartedAt } from './agent-turn-start'

const working = { turnStartedAt: 1_000, state: 'working' as const }

it('starts a new clock for an explicit user prompt', () => {
  expect(
    resolveTurnStartedAt(
      working,
      { source: 'claude', hookEventName: 'UserPromptSubmit', hasExplicitPrompt: true },
      'working',
      5_000
    )
  ).toBe(5_000)
})

it('keeps the clock when a working provider restarts its own turn', () => {
  expect(
    resolveTurnStartedAt(
      working,
      { source: 'antigravity', hookEventName: 'PreInvocation', opensTurn: true },
      'working',
      5_000
    )
  ).toBe(1_000)
  expect(
    resolveTurnStartedAt(
      working,
      { source: 'codex', hookEventName: 'UserPromptSubmit' },
      'working',
      9_000
    )
  ).toBe(1_000)
})

it('keeps the clock across replays and child events', () => {
  expect(
    resolveTurnStartedAt(
      working,
      {
        source: 'claude',
        hookEventName: 'UserPromptSubmit',
        hasExplicitPrompt: true,
        isReplay: true
      },
      'working',
      5_000
    )
  ).toBe(1_000)
  expect(
    resolveTurnStartedAt(
      working,
      {
        source: 'claude',
        hookEventName: 'UserPromptSubmit',
        hasExplicitPrompt: true,
        toolAgentId: 'child'
      },
      'working',
      5_000
    )
  ).toBe(1_000)
})

it('does not inherit a finished turn after an undated return to work', () => {
  expect(
    resolveTurnStartedAt(
      { turnStartedAt: 1_000, state: 'done' },
      { source: 'claude', hookEventName: 'PreToolUse' },
      'working',
      5_000
    )
  ).toBeUndefined()
})

it('starts the clock at a new session boundary or after done', () => {
  expect(
    resolveTurnStartedAt(
      working,
      {
        source: 'claude',
        hookEventName: 'UserPromptSubmit',
        hasExplicitPrompt: true,
        sessionBoundary: true
      },
      'working',
      5_000
    )
  ).toBeUndefined()
  // A boundary row without a prompt must not inherit the prior turn's clock.
  expect(
    resolveTurnStartedAt(
      working,
      { source: 'claude', hookEventName: 'SessionStart', sessionBoundary: true },
      'working',
      5_000
    )
  ).toBeUndefined()
  expect(
    resolveTurnStartedAt(
      { turnStartedAt: 1_000, state: 'done' },
      { source: 'antigravity', hookEventName: 'PreInvocation', opensTurn: true },
      'working',
      5_000
    )
  ).toBe(5_000)
})

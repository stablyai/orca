import { describe, expect, it } from 'vitest'
import {
  decideWorkerAgentFallback,
  parseWorkerFallbackAgents,
  workerFallbackTrigger
} from './worker-agent-fallback'

describe('parseWorkerFallbackAgents', () => {
  it('reads repeated and comma-separated flags in order, and none clears', () => {
    expect(parseWorkerFallbackAgents(['codex,gemini', 'claude'])).toEqual({
      agents: ['codex', 'gemini', 'claude']
    })
    expect(parseWorkerFallbackAgents(['none'])).toEqual({ agents: [] })
    expect(parseWorkerFallbackAgents([])).toEqual({ agents: [] })
    expect(parseWorkerFallbackAgents(['codex,../x'])).toEqual({ invalid: '../x' })
  })
})

describe('workerFallbackTrigger', () => {
  it('moves only on a confirmed limit or a sign-in wait', () => {
    expect(
      workerFallbackTrigger({ reason: 'errored', requestError: { kind: 'usageLimitReached' } })
    ).toBe('usage-limit')
    expect(workerFallbackTrigger({ reason: 'start-blocked', blockedStart: { signIn: true } })).toBe(
      'sign-in'
    )
    expect(
      workerFallbackTrigger({ reason: 'errored', requestError: { kind: 'notSignedIn' } })
    ).toBe('sign-in')
    // An ordinary error, a failed build, a finished turn or any other start screen never does.
    expect(workerFallbackTrigger({ reason: 'errored', requestError: {} })).toBeNull()
    expect(
      workerFallbackTrigger({ reason: 'errored', requestError: { kind: 'providerError' } })
    ).toBeNull()
    expect(workerFallbackTrigger({ reason: 'finished' })).toBeNull()
    expect(workerFallbackTrigger({ reason: 'start-blocked', blockedStart: {} })).toBeNull()
  })
})

describe('decideWorkerAgentFallback', () => {
  const base = {
    agent: 'claude',
    fallbackAgents: ['codex', 'claude', 'gemini', 'codex'],
    modelPinned: false,
    reusedTerminal: false,
    trigger: 'usage-limit' as const
  }

  it('starts the next agent in order, without the one that ran or repeats', () => {
    expect(decideWorkerAgentFallback(base)).toEqual({
      switch: true,
      next: 'codex',
      remaining: ['gemini'],
      trigger: 'usage-limit'
    })
  })

  it('keeps the worker where it is otherwise', () => {
    expect(decideWorkerAgentFallback({ ...base, fallbackAgents: [] })).toEqual({
      switch: false,
      why: 'no-list'
    })
    expect(decideWorkerAgentFallback({ ...base, trigger: null })).toEqual({
      switch: false,
      why: 'no-trigger'
    })
    expect(decideWorkerAgentFallback({ ...base, modelPinned: true })).toEqual({
      switch: false,
      why: 'model-pinned'
    })
    expect(decideWorkerAgentFallback({ ...base, reusedTerminal: true })).toEqual({
      switch: false,
      why: 'reused-terminal'
    })
    expect(decideWorkerAgentFallback({ ...base, fallbackAgents: ['claude'] })).toEqual({
      switch: false,
      why: 'exhausted'
    })
  })
})

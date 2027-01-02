import { describe, expect, it } from 'vitest'
import {
  decideWorkerAgentFallback,
  normalizeWorkerFallbackEntries,
  parseWorkerFallbackAgents,
  resolveWorkerFallbackAgents,
  workerFallbackTrigger
} from './worker-agent-fallback'

describe('parseWorkerFallbackAgents', () => {
  it('reads repeated and comma-separated flags in order, and none clears', () => {
    expect(parseWorkerFallbackAgents(['codex,gemini', 'claude'])).toEqual({
      entries: [{ agent: 'codex' }, { agent: 'gemini' }, { agent: 'claude' }]
    })
    expect(parseWorkerFallbackAgents(['none'])).toEqual({ entries: [] })
    expect(parseWorkerFallbackAgents([])).toEqual({ entries: [] })
    expect(parseWorkerFallbackAgents(['codex,../x'])).toEqual({ invalid: '../x' })
    expect(parseWorkerFallbackAgents(['opencode:local/a\\,b,codex'])).toEqual({
      entries: [{ agent: 'opencode', model: 'local/a,b' }, { agent: 'codex' }]
    })
  })

  it('reads agent[:model[@effort]], refusing a model the agent lacks or an effort it does not offer', () => {
    expect(parseWorkerFallbackAgents(['claude:opus@high,claude:sonnet', 'MyCodex'])).toEqual({
      entries: [
        { agent: 'claude', model: 'opus', effort: 'high' },
        { agent: 'claude', model: 'sonnet' },
        { agent: 'MyCodex' }
      ]
    })
    expect(parseWorkerFallbackAgents(['gemini:opus'])).toMatchObject({
      error: expect.stringContaining('no model "opus"')
    })
    expect(parseWorkerFallbackAgents(['gemini:gemini-2.5-pro@high'])).toMatchObject({
      error: expect.stringContaining('does not offer effort')
    })
    // A configured alias has no catalog until it resolves, so its effort is checked then.
    const alias = { agent: 'MyClaude', model: 'opus', effort: 'high' }
    expect(parseWorkerFallbackAgents(['MyClaude:opus@high'])).toEqual({ entries: [alias] })
    expect(normalizeWorkerFallbackEntries({ agent: 'codex' }, [alias])).toEqual([alias])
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
  const named = (...agents: string[]) => agents.map((agent) => ({ agent }))
  const base = {
    agent: 'claude',
    fallbackAgents: named('codex', 'claude', 'gemini', 'codex'),
    modelPinned: false,
    reusedTerminal: false,
    trigger: 'usage-limit' as const
  }

  it('starts the next agent in order, without the one that ran or repeats', () => {
    expect(decideWorkerAgentFallback(base)).toEqual({
      switch: true,
      next: { agent: 'codex' },
      remaining: named('gemini'),
      trigger: 'usage-limit'
    })
  })

  it('moves to another model of the same agent, skipping the model it runs on', () => {
    const opus = { agent: 'claude', model: 'opus' }
    const sonnet = { agent: 'claude', model: 'sonnet', effort: 'low' }
    const list = [opus, sonnet, { agent: 'codex' }]
    expect(decideWorkerAgentFallback({ ...base, fallbackAgents: list })).toMatchObject({
      next: opus,
      remaining: [sonnet, { agent: 'codex' }]
    })
    expect(
      decideWorkerAgentFallback({ ...base, model: 'opus', fallbackAgents: list })
    ).toMatchObject({ next: sonnet, remaining: [{ agent: 'codex' }] })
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
    expect(decideWorkerAgentFallback({ ...base, fallbackAgents: named('claude') })).toEqual({
      switch: false,
      why: 'exhausted'
    })
  })
})

describe('resolveWorkerFallbackAgents', () => {
  const shared = ['codex', 'claude']
  const start = {
    shared,
    movedByFallback: false,
    modelPinned: false,
    reusedTerminal: false,
    onServer: false
  }

  it('uses the shared list only for a flagless start that can move', () => {
    expect(resolveWorkerFallbackAgents({ ...start, requested: undefined })).toEqual(shared)
    expect(resolveWorkerFallbackAgents({ ...start, requested: ['gemini'] })).toEqual(['gemini'])
    expect(resolveWorkerFallbackAgents({ ...start, requested: [] })).toEqual([])
    for (const pinned of [{ modelPinned: true }, { reusedTerminal: true }, { onServer: true }]) {
      expect(resolveWorkerFallbackAgents({ ...start, ...pinned, requested: undefined })).toEqual([])
    }
  })

  it('never gives a move the shared list back, so it cannot return to an agent it left', () => {
    expect(
      resolveWorkerFallbackAgents({ ...start, movedByFallback: true, requested: undefined })
    ).toEqual([])
    expect(
      resolveWorkerFallbackAgents({ ...start, movedByFallback: true, requested: ['gemini'] })
    ).toEqual(['gemini'])
  })
})

import { expect, it, vi } from 'vitest'
import type { AgentSessionOptionsResult } from '../protocol/agent-session-options-result'
import { structuredAgentSessionSeedCatalog } from '../model-catalog/structured-agent-session-seed-catalog'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import {
  applyStructuredAgentSessionModelCatalog,
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../structured-agent-session-options'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView
} from '../view/structured-agent-session-option-view'
import { canSetStructuredAgentSessionOption } from '../view/structured-agent-session-option-snapshot'
import { createStructuredAgentSessionOptionsReadOwner } from './structured-agent-session-options-read-owner'

it('hides canSwitchAccount after a failed options read until the next accepted read', async () => {
  vi.useFakeTimers()
  const seed = () => createStructuredAgentSessionOptionState('claude')
  const reader = createStructuredAgentSessionOptionsReadOwner(seed())
  const owner = ['claude', 'session-a']
  const recovered: AgentSessionOptionsResult = {
    models: [],
    current: {},
    acceptsImages: true,
    canSwitchAccount: true
  }
  let unavailable = false
  const detach = reader.attach({
    owner,
    reset: [],
    sessionId: 'session-a',
    fence: 1,
    seed,
    controller: createStructuredSessionSelectionController(() => {}),
    eligible: true,
    optionCatalog: null,
    newLaunch: false,
    coherentCatalog: false,
    authority: () => 'host',
    isCurrent: () => true,
    request: async () => {
      if (unavailable) {
        throw new Error('options unavailable')
      }
      return structuredClone(recovered)
    }
  })
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(reader.supportFor(owner)?.result.canSwitchAccount).toBe(true)

    unavailable = true
    reader.invalidate()
    await vi.advanceTimersByTimeAsync(0)
    expect(reader.supportFor(owner)?.result).toMatchObject({
      canSwitchAccount: false,
      acceptsImages: true
    })

    unavailable = false
    await vi.runAllTimersAsync()
    expect(reader.supportFor(owner)?.result.canSwitchAccount).toBe(true)
  } finally {
    detach()
    vi.useRealTimers()
  }
})

it('omits authoritative selection after markAway until the next options answer, forwarding only local picks', async () => {
  vi.useFakeTimers()
  const antigravityCatalog = structuredAgentSessionSeedCatalog('antigravity')
  const claudeCatalog = structuredAgentSessionSeedCatalog('claude')
  const answer: AgentSessionOptionsResult = {
    models: [],
    current: {
      effort: 'xhigh',
      acceptedInputSources: { effort: 'saved' },
      defaulted: []
    },
    acceptsImages: true
  }
  const seed = () => createStructuredAgentSessionOptionState('antigravity', antigravityCatalog)
  const reader = createStructuredAgentSessionOptionsReadOwner(
    applyStructuredAgentSessionOptions(seed(), antigravityCatalog, answer, { newLaunch: false })
  )

  expect(
    structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(reader.optionStateRef.current, undefined, {}),
      false
    )
  ).toEqual({ selection: { effort: 'xhigh' } })

  reader.markAway()
  expect(
    structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(reader.optionStateRef.current, undefined, {}),
      false
    )
  ).toEqual({})
  expect(
    structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(reader.optionStateRef.current, undefined, {
        effort: 'medium'
      }),
      false
    )
  ).toEqual({ options: { effort: 'medium' } })

  // Unpicked policy defaults (e.g. Claude fastMode=false from catalog load) must not ship as options.
  const claudeWithCatalog = applyStructuredAgentSessionModelCatalog(
    createStructuredAgentSessionOptionState('claude', claudeCatalog),
    claudeCatalog,
    {
      origin: 'probe',
      models: [
        {
          id: 'claude-sonnet-4-6',
          label: 'Sonnet 4.6',
          isDefault: true,
          efforts: [],
          supportsFastMode: true
        }
      ],
      fastModeSupport: { supported: true },
      fetchedAt: 1
    },
    { newLaunch: false }
  )
  expect(
    structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(claudeWithCatalog, undefined, {}),
      false
    )
  ).toEqual({})

  const detach = reader.attach({
    owner: ['antigravity', 'session-1'],
    reset: [],
    sessionId: 'session-1',
    fence: 1,
    seed,
    controller: createStructuredSessionSelectionController(() => {}),
    eligible: true,
    optionCatalog: antigravityCatalog,
    newLaunch: false,
    coherentCatalog: false,
    authority: () => 'host',
    isCurrent: () => true,
    request: async () => structuredClone(answer)
  })
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(
      structuredAgentSessionMessageSendControl(
        structuredAgentSessionOptionView(reader.optionStateRef.current, undefined, {}),
        false
      )
    ).toEqual({ selection: { effort: 'xhigh' } })
  } finally {
    detach()
    vi.useRealTimers()
  }
})

// The host refuses the switch either way; the picker must not offer it in between.
it('keeps a held chat on its agent until the next options answer, across markAway and a reset', () => {
  const seed = structuredAgentSessionSeedCatalog('ouro')
  const ada = { id: 'ada', label: 'Ada', isDefault: false, efforts: [] }
  const atlas = { id: 'atlas', label: 'Atlas', isDefault: false, efforts: [] }
  const held = applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState('ouro', seed),
    seed,
    {
      models: [ada, atlas],
      listedModelIds: ['ada', 'atlas'],
      current: { model: 'ada' },
      sessionNeverStarted: false,
      holdsProviderConversation: true
    }
  )
  const reader = createStructuredAgentSessionOptionsReadOwner(held)
  const canSwitch = () =>
    canSetStructuredAgentSessionOption(reader.optionStateRef.current, 'model', 'atlas')
  expect(canSwitch()).toBe(false)

  reader.markAway()
  expect(canSwitch()).toBe(false)

  const owner = ['ouro', 'session-a']
  const attach = (reset: unknown[]) =>
    reader.attach({
      owner,
      reset,
      sessionId: 'session-a',
      fence: 1,
      seed: () => createStructuredAgentSessionOptionState('ouro', seed),
      controller: createStructuredSessionSelectionController(() => {}),
      eligible: true,
      optionCatalog: null,
      newLaunch: false,
      coherentCatalog: false,
      authority: () => 'host',
      isCurrent: () => true,
      request: () => new Promise<never>(() => {})
    })
  attach([1])()
  attach([2])()
  expect(canSwitch()).toBe(false)
})

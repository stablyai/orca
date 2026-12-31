import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionOptionsResult } from '../protocol/agent-session-options-result'
import { structuredAgentSessionSeedCatalog } from '../model-catalog/structured-agent-session-seed-catalog'
import { createStructuredAgentSessionOptionState } from '../structured-agent-session-options'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import { createStructuredAgentSessionOptionsReadOwner } from './structured-agent-session-options-read-owner'

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function makeController() {
  return createStructuredSessionSelectionController(() => {})
}

function piOptionsResult(
  overrides: Partial<AgentSessionOptionsResult> = {}
): AgentSessionOptionsResult {
  return {
    agent: 'pi',
    providerSwitchedAtFence: 0,
    models: [
      {
        id: 'pi-pro',
        label: 'Pi Pro',
        isDefault: true,
        efforts: [
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' }
        ]
      }
    ],
    listedModelIds: ['pi-pro'],
    current: {
      acceptedInputSources: { model: 'saved', effort: 'saved' },
      model: 'pi-pro',
      effort: 'high',
      reportedEffort: 'medium',
      fallbackModel: 'pi-lite',
      permissionMode: 'acceptEdits'
    },
    ...overrides
  }
}

describe('createStructuredAgentSessionOptionsReadOwner', () => {
  it('rejects mismatched result.agent before applying options, support or retiring picks while reporting tagged evidence', async () => {
    const catalog = structuredAgentSessionSeedCatalog('claude')!
    const seed = () => createStructuredAgentSessionOptionState('claude', catalog)
    const owner = createStructuredAgentSessionOptionsReadOwner(seed())
    const controller = makeController()
    const retireSpy = vi.spyOn(controller, 'retire')
    const accepted = vi.fn()
    const observed: { agent: string; fence: number }[] = []
    const ownerKey = ['claude', 'sess-1', 'local', 'claude:sess-1', 'local'] as const

    const detach = owner.attach({
      owner: ownerKey,
      reset: ['ctx-1', 'local', controller],
      sessionId: 'sess-1',
      fence: 2,
      seed,
      controller,
      eligible: true,
      optionCatalog: catalog,
      newLaunch: false,
      coherentCatalog: true,
      authority: () => 'local',
      isCurrent: () => true,
      request: async () => ({
        agent: 'antigravity',
        providerSwitchedAtFence: 4,
        models: [
          {
            id: 'gemini-4-neon',
            label: 'Gemini 4 Neon',
            isDefault: true,
            efforts: [{ value: 'high', label: 'High' }]
          }
        ],
        listedModelIds: ['gemini-4-neon'],
        current: {
          acceptedInputSources: { model: 'saved', effort: 'saved' },
          model: 'gemini-4-neon',
          effort: 'high'
        }
      }),
      accepted,
      onProviderObserved: (agent, fence) => observed.push({ agent, fence })
    })

    await flushMicrotasks()
    expect(observed).toEqual([{ agent: 'antigravity', fence: 4 }])
    expect(owner.getSnapshot().optionState.record.values.model).toBeUndefined()
    expect(owner.supportFor(ownerKey)).toBeNull()
    expect(accepted).not.toHaveBeenCalled()
    expect(retireSpy).not.toHaveBeenCalled()
    detach()
  })

  it('forwards tagged evidence on matching fence-advancing replies and preserves legacy untagged behavior', async () => {
    const catalog = structuredAgentSessionSeedCatalog('claude')!
    const seed = () => createStructuredAgentSessionOptionState('claude', catalog)
    const owner = createStructuredAgentSessionOptionsReadOwner(seed())
    const controller = makeController()
    const observed: { agent: string; fence: number }[] = []
    const ownerKey = ['claude', 'sess-1', 'local', 'claude:sess-1', 'local'] as const

    const d1 = owner.attach({
      owner: ownerKey,
      reset: ['ctx-1', 'local', controller],
      sessionId: 'sess-1',
      fence: 5,
      seed,
      controller,
      eligible: true,
      optionCatalog: catalog,
      newLaunch: false,
      coherentCatalog: true,
      authority: () => 'local',
      isCurrent: () => true,
      request: async () => ({
        agent: 'claude',
        providerSwitchedAtFence: 5,
        models: [
          {
            id: 'claude-opus-5-6',
            label: 'Opus',
            isDefault: true,
            efforts: [{ value: 'medium', label: 'Medium' }]
          }
        ],
        listedModelIds: ['claude-opus-5-6'],
        current: {
          acceptedInputSources: { model: 'saved' },
          model: 'claude-opus-5-6'
        }
      }),
      onProviderObserved: (agent, fence) => observed.push({ agent, fence })
    })
    await flushMicrotasks()
    expect(observed).toEqual([{ agent: 'claude', fence: 5 }])
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('claude-opus-5-6')
    d1()

    // Legacy untagged host: no agent or providerSwitchedAtFence.
    const d2 = owner.attach({
      owner: ownerKey,
      reset: ['ctx-2', 'local', controller],
      sessionId: 'sess-1',
      fence: 6,
      seed,
      controller,
      eligible: true,
      optionCatalog: catalog,
      newLaunch: false,
      coherentCatalog: true,
      authority: () => 'local',
      isCurrent: () => true,
      request: async () => ({
        models: [
          {
            id: 'claude-sonnet-4-6',
            label: 'Sonnet',
            isDefault: true,
            efforts: [{ value: 'medium', label: 'Medium' }]
          }
        ],
        listedModelIds: ['claude-sonnet-4-6'],
        current: {
          acceptedInputSources: { model: 'saved' },
          model: 'claude-sonnet-4-6'
        }
      }),
      onProviderObserved: (agent, fence) => observed.push({ agent, fence })
    })
    await flushMicrotasks()
    expect(observed).toEqual([{ agent: 'claude', fence: 5 }])
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('claude-sonnet-4-6')
    d2()
  })

  it('preserves answered options, display fields, permissionMode and support across two controller rotations at unchanged fence, clears on fence change, and resets on machine retirement', async () => {
    const catalog = structuredAgentSessionSeedCatalog('pi')!
    const seed = () => createStructuredAgentSessionOptionState('pi', catalog)
    const owner = createStructuredAgentSessionOptionsReadOwner(seed())
    const lifetime1 = new AbortController().signal
    const ownerKey1 = ['pi', 'sess-1', 'env-1', 'pi:sess-1', lifetime1] as const
    const controller1 = makeController()
    const pending: { resolve?: (result: AgentSessionOptionsResult) => void } = {}
    let requests = 0

    const attachWith = (
      ownerKey: readonly unknown[],
      controller: ReturnType<typeof makeController>,
      fence: number,
      request: () => Promise<AgentSessionOptionsResult>
    ) =>
      owner.attach({
        owner: ownerKey,
        reset: [`ctx:${fence}`, 'auth', controller],
        sessionId: 'sess-1',
        fence,
        seed,
        controller,
        eligible: true,
        optionCatalog: catalog,
        newLaunch: false,
        coherentCatalog: true,
        authority: () => 'auth',
        isCurrent: () => true,
        request
      })

    const d1 = attachWith(ownerKey1, controller1, 3, async () => {
      requests += 1
      return piOptionsResult()
    })
    await flushMicrotasks()
    expect(requests).toBe(1)
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('pi-pro')
    expect(owner.getSnapshot().optionState.record.values.effort?.value).toBe('high')
    expect(owner.getSnapshot().optionState.reportedEffort).toBe('medium')
    expect(owner.getSnapshot().optionState.fallbackModel).toBe('pi-lite')
    expect(owner.getSnapshot().optionState.permissionMode).toBe('acceptEdits')
    expect(owner.supportFor(ownerKey1)?.fence).toBe(3)

    // Pending pick on controller1 is abandoned on rotation and never copied to controller2.
    const pendingPick = controller1.issue('model', 'pi-lite', 'pi-lite')
    controller1.abandon()
    await expect(pendingPick.result).resolves.toEqual({ kind: 'superseded' })
    d1()

    // Rotation 1 at unchanged fence 3 (reply stays pending).
    const controller2 = makeController()
    const d2 = attachWith(
      ownerKey1,
      controller2,
      3,
      () => new Promise<AgentSessionOptionsResult>((resolve) => (pending.resolve = resolve))
    )
    expect(controller2.overlay()).toEqual({})
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('pi-pro')
    expect(owner.getSnapshot().optionState.record.values.effort?.value).toBe('high')
    expect(owner.getSnapshot().optionState.reportedEffort).toBe('medium')
    expect(owner.getSnapshot().optionState.fallbackModel).toBe('pi-lite')
    expect(owner.getSnapshot().optionState.permissionMode).toBe('acceptEdits')
    expect(owner.supportFor(ownerKey1)?.fence).toBe(3)

    // Rotation 2 at unchanged fence 3 before rotation 1 answered.
    d2()
    const controller3 = makeController()
    const d3 = attachWith(
      ownerKey1,
      controller3,
      3,
      () => new Promise<AgentSessionOptionsResult>(() => {})
    )
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('pi-pro')
    expect(owner.getSnapshot().optionState.record.values.effort?.value).toBe('high')
    expect(owner.getSnapshot().optionState.reportedEffort).toBe('medium')
    expect(owner.getSnapshot().optionState.fallbackModel).toBe('pi-lite')
    expect(owner.getSnapshot().optionState.permissionMode).toBe('acceptEdits')
    expect(owner.supportFor(ownerKey1)?.fence).toBe(3)

    // Resolve old lease 2 — must be ignored.
    pending.resolve?.(piOptionsResult({ current: { model: 'stale-model' } }))
    await flushMicrotasks()
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('pi-pro')

    // Actual fence advance clears reportedEffort and fallbackModel.
    d3()
    const d4 = attachWith(
      ownerKey1,
      controller3,
      4,
      () => new Promise<AgentSessionOptionsResult>(() => {})
    )
    expect(owner.getSnapshot().optionState.reportedEffort).toBeUndefined()
    expect(owner.getSnapshot().optionState.fallbackModel).toBeUndefined()
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('pi-pro')

    // Machine retirement (new lifetime signal -> different owner) resets cleanly to seed and drops support.
    d4()
    const lifetime2 = new AbortController().signal
    const ownerKey2 = ['pi', 'sess-1', 'env-1', 'pi:sess-1', lifetime2] as const
    const d5 = attachWith(
      ownerKey2,
      makeController(),
      4,
      () => new Promise<AgentSessionOptionsResult>(() => {})
    )
    expect(owner.getSnapshot().optionState.record.values.model).toBeUndefined()
    expect(owner.getSnapshot().optionState.permissionMode).toBeNull()
    expect(owner.supportFor(ownerKey2)).toBeNull()
    d5()
  })
})

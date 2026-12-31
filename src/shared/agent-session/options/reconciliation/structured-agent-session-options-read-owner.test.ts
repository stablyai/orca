import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionOptionsResult } from '../protocol/agent-session-options-result'
import { structuredAgentSessionSeedCatalog } from '../model-catalog/structured-agent-session-seed-catalog'
import { createStructuredAgentSessionOptionState } from '../structured-agent-session-options'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import { createStructuredAgentSessionOptionsReadOwner } from './structured-agent-session-options-read-owner'

const flushMicrotasks = () =>
  Promise.resolve()
    .then(() => {})
    .then(() => {})
    .then(() => {})
const makeController = () => createStructuredSessionSelectionController(() => {})
const neverResolve = () => new Promise<AgentSessionOptionsResult>(() => {})

const modelResult = (
  modelId: string,
  label: string,
  extra: Partial<AgentSessionOptionsResult> = {}
): AgentSessionOptionsResult => ({
  models: [
    { id: modelId, label, isDefault: true, efforts: [{ value: 'medium', label: 'Medium' }] }
  ],
  listedModelIds: [modelId],
  current: { acceptedInputSources: { model: 'saved' }, model: modelId },
  ...extra
})

const piOptionsResult = (
  overrides: Partial<AgentSessionOptionsResult> = {}
): AgentSessionOptionsResult => ({
  ...modelResult('pi-pro', 'Pi Pro', { agent: 'pi', providerSwitchedAtFence: 0 }),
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
  current: {
    acceptedInputSources: { model: 'saved', effort: 'saved' },
    model: 'pi-pro',
    effort: 'high',
    reportedEffort: 'medium',
    fallbackModel: 'pi-lite',
    permissionMode: 'acceptEdits'
  },
  ...overrides
})

function createHarness(agent: 'claude' | 'pi', authority = 'local') {
  const catalog = structuredAgentSessionSeedCatalog(agent)!
  const seed = () => createStructuredAgentSessionOptionState(agent, catalog)
  const owner = createStructuredAgentSessionOptionsReadOwner(seed())
  const attach = (
    ownerKey: readonly unknown[],
    controller: ReturnType<typeof makeController>,
    fence: number,
    request: () => Promise<AgentSessionOptionsResult>,
    extra: {
      accepted?: () => void
      onProviderObserved?: (agent: string, fence: number) => void
    } = {}
  ) =>
    owner.attach({
      owner: ownerKey,
      reset: [`ctx:${fence}`, authority, controller],
      sessionId: 'sess-1',
      fence,
      seed,
      controller,
      eligible: true,
      optionCatalog: catalog,
      newLaunch: false,
      coherentCatalog: true,
      authority: () => authority,
      isCurrent: () => true,
      request,
      ...extra
    })
  return { owner, attach }
}

function expectPiSnapshot(
  owner: ReturnType<typeof createStructuredAgentSessionOptionsReadOwner>,
  ownerKey: readonly unknown[]
) {
  const { optionState } = owner.getSnapshot()
  expect(optionState).toMatchObject({
    reportedEffort: 'medium',
    fallbackModel: 'pi-lite',
    permissionMode: 'acceptEdits'
  })
  expect(optionState.record.values.model?.value).toBe('pi-pro')
  expect(optionState.record.values.effort?.value).toBe('high')
  expect(owner.supportFor(ownerKey)?.fence).toBe(3)
}

describe('createStructuredAgentSessionOptionsReadOwner', () => {
  it('rejects mismatched result.agent before applying options, support or retiring picks while reporting tagged evidence', async () => {
    const { owner, attach } = createHarness('claude')
    const controller = makeController()
    const retireSpy = vi.spyOn(controller, 'retire')
    const accepted = vi.fn()
    const observed: { agent: string; fence: number }[] = []
    const ownerKey = ['claude', 'sess-1', 'local', 'claude:sess-1', 'local'] as const

    const detach = attach(
      ownerKey,
      controller,
      2,
      async () =>
        modelResult('gemini-4-neon', 'Gemini 4 Neon', {
          agent: 'antigravity',
          providerSwitchedAtFence: 4
        }),
      { accepted, onProviderObserved: (agent, fence) => observed.push({ agent, fence }) }
    )

    await flushMicrotasks()
    expect(observed).toEqual([{ agent: 'antigravity', fence: 4 }])
    expect(owner.getSnapshot().optionState.record.values.model).toBeUndefined()
    expect(owner.supportFor(ownerKey)).toBeNull()
    expect(accepted).not.toHaveBeenCalled()
    expect(retireSpy).not.toHaveBeenCalled()
    detach()
  })

  it('forwards tagged evidence on matching fence-advancing replies and preserves legacy untagged behavior', async () => {
    const { owner, attach } = createHarness('claude')
    const controller = makeController()
    const observed: { agent: string; fence: number }[] = []
    const ownerKey = ['claude', 'sess-1', 'local', 'claude:sess-1', 'local'] as const
    const onProviderObserved = (agent: string, fence: number) => observed.push({ agent, fence })

    const d1 = attach(
      ownerKey,
      controller,
      5,
      async () =>
        modelResult('claude-opus-5-6', 'Opus', { agent: 'claude', providerSwitchedAtFence: 5 }),
      { onProviderObserved }
    )
    await flushMicrotasks()
    expect(observed).toEqual([{ agent: 'claude', fence: 5 }])
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('claude-opus-5-6')
    d1()

    // Legacy untagged host: no agent or providerSwitchedAtFence.
    const d2 = attach(
      ownerKey,
      controller,
      6,
      async () => modelResult('claude-sonnet-4-6', 'Sonnet'),
      {
        onProviderObserved
      }
    )
    await flushMicrotasks()
    expect(observed).toEqual([{ agent: 'claude', fence: 5 }])
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('claude-sonnet-4-6')
    d2()
  })

  it('preserves answered options, display fields, permissionMode and support across two controller rotations at unchanged fence, clears on fence change, and resets on machine retirement', async () => {
    const { owner, attach } = createHarness('pi', 'auth')
    const ownerKey1 = ['pi', 'sess-1', 'env-1', 'pi:sess-1', new AbortController().signal] as const
    const controller1 = makeController()
    const pending: { resolve?: (result: AgentSessionOptionsResult) => void } = {}
    let requests = 0

    const d1 = attach(ownerKey1, controller1, 3, async () => {
      requests += 1
      return piOptionsResult()
    })
    await flushMicrotasks()
    expect(requests).toBe(1)
    expectPiSnapshot(owner, ownerKey1)

    // Pending pick on controller1 is abandoned on rotation and never copied to controller2.
    const pendingPick = controller1.issue('model', 'pi-lite', 'pi-lite')
    controller1.abandon()
    await expect(pendingPick.result).resolves.toEqual({ kind: 'superseded' })
    d1()

    // Rotation 1 at unchanged fence 3 (reply stays pending).
    const controller2 = makeController()
    const d2 = attach(
      ownerKey1,
      controller2,
      3,
      () => new Promise<AgentSessionOptionsResult>((resolve) => (pending.resolve = resolve))
    )
    expect(controller2.overlay()).toEqual({})
    expectPiSnapshot(owner, ownerKey1)

    // Rotation 2 at unchanged fence 3 before rotation 1 answered.
    d2()
    const controller3 = makeController()
    const d3 = attach(ownerKey1, controller3, 3, neverResolve)
    expectPiSnapshot(owner, ownerKey1)

    // Resolve old lease 2 — must be ignored.
    pending.resolve?.(piOptionsResult({ current: { model: 'stale-model' } }))
    await flushMicrotasks()
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('pi-pro')

    // Actual fence advance clears reportedEffort and fallbackModel.
    d3()
    const d4 = attach(ownerKey1, controller3, 4, neverResolve)
    expect(owner.getSnapshot().optionState.reportedEffort).toBeUndefined()
    expect(owner.getSnapshot().optionState.fallbackModel).toBeUndefined()
    expect(owner.getSnapshot().optionState.record.values.model?.value).toBe('pi-pro')

    // Machine retirement (new lifetime signal -> different owner) resets cleanly to seed and drops support.
    d4()
    const ownerKey2 = ['pi', 'sess-1', 'env-1', 'pi:sess-1', new AbortController().signal] as const
    const d5 = attach(ownerKey2, makeController(), 4, neverResolve)
    expect(owner.getSnapshot().optionState.record.values.model).toBeUndefined()
    expect(owner.getSnapshot().optionState.permissionMode).toBeNull()
    expect(owner.supportFor(ownerKey2)).toBeNull()
    d5()
  })
})

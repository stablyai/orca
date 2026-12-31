import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionOptionsResult } from '../protocol/agent-session-options-result'
import { structuredAgentSessionSeedCatalog } from '../model-catalog/structured-agent-session-seed-catalog'
import { createStructuredAgentSessionOptionState } from '../structured-agent-session-options'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import { createStructuredAgentSessionOptionsReadOwner } from './structured-agent-session-options-read-owner'

type OptRes = AgentSessionOptionsResult
type Ctrl = ReturnType<typeof makeCtrl>
const flush = () => new Promise<void>((r) => queueMicrotask(() => queueMicrotask(r)))
const makeCtrl = () => createStructuredSessionSelectionController(() => {})
const hang = () => new Promise<OptRes>(() => {})
const CLAUDE_OWNER = ['claude', 'sess-1', 'local', 'claude:sess-1', 'local'] as const
const optRes = (id: string, extra?: Partial<OptRes>, eff = ['medium']): OptRes => ({
  models: [{ id, label: id, isDefault: true, efforts: eff.map((v) => ({ value: v, label: v })) }],
  listedModelIds: [id],
  current: { acceptedInputSources: { model: 'saved' }, model: id },
  ...extra
})
const PI_CUR = {
  acceptedInputSources: { model: 'saved' as const, effort: 'saved' as const },
  model: 'pi-pro',
  effort: 'high',
  reportedEffort: 'medium',
  fallbackModel: 'pi-lite',
  permissionMode: 'acceptEdits'
}
const piRes = (current = PI_CUR) =>
  optRes('pi-pro', { agent: 'pi', providerSwitchedAtFence: 0, current }, ['medium', 'high'])
const BASE = {
  sessionId: 'sess-1',
  eligible: true,
  newLaunch: false,
  coherentCatalog: true,
  isCurrent: () => true
}

type Extra = { accepted?: () => void; onProviderObserved?: (agent: string, fence: number) => void }
function createHarness(agent: 'claude' | 'pi', authority = 'local') {
  const optionCatalog = structuredAgentSessionSeedCatalog(agent)!
  const seed = () => createStructuredAgentSessionOptionState(agent, optionCatalog)
  const owner = createStructuredAgentSessionOptionsReadOwner(seed())
  const attach = (
    key: readonly unknown[],
    ctrl: Ctrl,
    fence: number,
    request: () => Promise<OptRes>,
    extra?: Extra
  ) =>
    owner.attach({
      ...BASE,
      owner: key,
      reset: [`ctx:${fence}`, authority, ctrl],
      fence,
      seed,
      controller: ctrl,
      optionCatalog,
      authority: () => authority,
      request,
      ...extra
    })
  const snap = () => owner.getSnapshot().optionState
  return { owner, attach, snap, model: () => snap().record.values.model?.value }
}

describe('createStructuredAgentSessionOptionsReadOwner', () => {
  it('rejects mismatched result.agent, forwards tagged fence-advancing evidence, and preserves untagged replies', async () => {
    const { owner, attach, model } = createHarness('claude')
    const ctrl = makeCtrl()
    const retireSpy = vi.spyOn(ctrl, 'retire')
    const accepted = vi.fn()
    const observed: string[] = []
    const run = async (fence: number, reply: OptRes, acc?: () => void) => {
      const d = attach(CLAUDE_OWNER, ctrl, fence, async () => reply, {
        ...(acc ? { accepted: acc } : {}),
        onProviderObserved: (a, f) => observed.push(`${a}:${f}`)
      })
      await flush()
      d()
    }
    const ag = optRes('gemini-4-neon', { agent: 'antigravity', providerSwitchedAtFence: 4 })
    await run(2, ag, accepted)
    expect(observed).toEqual(['antigravity:4'])
    expect(model()).toBeUndefined()
    expect(owner.supportFor(CLAUDE_OWNER)).toBeNull()
    expect(accepted).not.toHaveBeenCalled()
    expect(retireSpy).not.toHaveBeenCalled()
    const cl5 = optRes('claude-opus-5-6', { agent: 'claude', providerSwitchedAtFence: 5 })
    await run(5, cl5)
    expect(observed).toEqual(['antigravity:4', 'claude:5'])
    expect(model()).toBe('claude-opus-5-6')
    await run(6, optRes('claude-sonnet-4-6'))
    expect(observed).toEqual(['antigravity:4', 'claude:5'])
    expect(model()).toBe('claude-sonnet-4-6')
  })

  it('preserves answered options across controller rotations at unchanged fence, clears on fence change, and resets on retirement', async () => {
    const { owner, attach, snap, model } = createHarness('pi', 'auth')
    const piKey = () => ['pi', 'sess-1', 'env-1', 'pi:sess-1', new AbortController().signal]
    const [k1, k2, c1, c2, c3] = [piKey(), piKey(), makeCtrl(), makeCtrl(), makeCtrl()]
    const expectPi = () => {
      expect(snap()).toMatchObject({
        reportedEffort: 'medium',
        fallbackModel: 'pi-lite',
        permissionMode: 'acceptEdits'
      })
      expect(model()).toBe('pi-pro')
      expect(snap().record.values.effort?.value).toBe('high')
      expect(owner.supportFor(k1)?.fence).toBe(3)
    }
    let resolvePending: ((r: OptRes) => void) | undefined
    let requests = 0
    const d1 = attach(k1, c1, 3, async () => ((requests += 1), piRes()))
    await flush()
    expect(requests).toBe(1)
    expectPi()
    const pendingPick = c1.issue('model', 'pi-lite', 'pi-lite')
    c1.abandon()
    await expect(pendingPick.result).resolves.toEqual({ kind: 'superseded' })
    d1()
    const d2 = attach(k1, c2, 3, () => new Promise((r) => void (resolvePending = r)))
    expect(c2.overlay()).toEqual({})
    expectPi()
    d2()
    const d3 = attach(k1, c3, 3, hang)
    expectPi()
    resolvePending?.(piRes({ ...PI_CUR, model: 'stale-model' }))
    await flush()
    expect(model()).toBe('pi-pro')
    d3()
    const d4 = attach(k1, c3, 4, hang)
    expect(snap().reportedEffort).toBeUndefined()
    expect(snap().fallbackModel).toBeUndefined()
    expect(model()).toBe('pi-pro')
    d4()
    const d5 = attach(k2, makeCtrl(), 4, hang)
    expect(model()).toBeUndefined()
    expect(snap().permissionMode).toBeNull()
    expect(owner.supportFor(k2)).toBeNull()
    d5()
  })
})

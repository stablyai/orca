import { describe, expect, it } from 'vitest'
import {
  planPoolPods,
  POD_JOIN_GRACE_MS,
  type ObservedPoolPod,
  type PoolPlanInput,
  type PoolPodMember
} from './pool-pod-plan'
import { DEFAULT_ON_DEMAND_SETTINGS, podSizeForStart } from './pool-on-demand-settings'

const DEF = { cpu: 2, memoryMib: 4096, ephemeralMib: 10240 }
const BIG = { cpu: 4, memoryMib: 8704, ephemeralMib: 10240 }
const NOW = 1_000_000_000

function pod(name: string, extra: Partial<ObservedPoolPod> = {}): ObservedPoolPod {
  return {
    name,
    phase: 'running',
    size: DEF,
    createdAtMs: NOW - 60_000,
    volume: null,
    used: false,
    demand: null,
    problem: null,
    ...extra
  }
}
const idle: PoolPodMember = {
  connected: true,
  disconnectedSinceMs: null,
  busy: false,
  agents: 0,
  keptOpenSinceMs: null
}
const busy: PoolPodMember = {
  connected: true,
  disconnectedSinceMs: null,
  busy: true,
  agents: 1,
  keptOpenSinceMs: null
}

function input(over: Partial<PoolPlanInput>): PoolPlanInput {
  return {
    settings: DEFAULT_ON_DEMAND_SETTINGS,
    defaultSize: DEF,
    persistence: false,
    pods: [],
    members: new Map(),
    demands: [],
    nowMs: NOW,
    agentsPerPod: 1,
    ...over
  }
}

describe('planPoolPods', () => {
  it('fills free agent slots before making a pod, then makes one for the overflow', () => {
    const settings = { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 0, maxPods: 5 }
    const demand = (key: string, ago: number) => ({
      key,
      size: DEF,
      sinceMs: NOW - ago,
      volume: null
    })
    const fresh = planPoolPods(
      input({
        settings,
        agentsPerPod: 3,
        demands: [demand('s1', 4), demand('s2', 3), demand('s3', 2), demand('s4', 1)]
      })
    )
    expect(fresh.create.map((c) => c.demand)).toEqual(['s1', 's4'])
    // Next step: s1's pod is starting and holds s2 and s3; s4 has its own.
    const next = planPoolPods(
      input({
        settings,
        agentsPerPod: 3,
        pods: [
          pod('p1', { phase: 'starting', demand: 's1' }),
          pod('p2', { phase: 'starting', demand: 's4' })
        ],
        demands: [demand('s1', 4), demand('s2', 3), demand('s3', 2), demand('s4', 1)]
      })
    )
    expect(next.create).toEqual([])
    // A busy pod with a free slot takes a start; a full one does not.
    const busyPods = planPoolPods(
      input({
        settings,
        agentsPerPod: 3,
        pods: [pod('full'), pod('half')],
        members: new Map([
          ['full', { ...busy, agents: 3 }],
          ['half', { ...busy, agents: 2 }]
        ]),
        demands: [demand('s5', 2), demand('s6', 1)]
      })
    )
    expect(busyPods.create.map((c) => c.demand)).toEqual(['s6'])
    expect(busyPods.delete).toEqual([])
  })
  it('counts free agent slots toward min idle: no warm pod while a running pod has room', () => {
    const settings = { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 2, maxPods: 5 }
    const withRoom = planPoolPods(
      input({
        settings,
        agentsPerPod: 3,
        pods: [pod('busy'), pod('warm')],
        members: new Map([
          ['busy', { ...busy, agents: 1 }],
          ['warm', idle]
        ])
      })
    )
    expect(withRoom.create).toEqual([])
    expect(withRoom.delete).toEqual([
      { name: 'warm', reason: 'more idle pods than the pool keeps' }
    ])
    // One slot left: a warm pod is kept (adding three), none is made.
    const oneLeft = planPoolPods(
      input({
        settings,
        agentsPerPod: 3,
        pods: [pod('busy'), pod('warm')],
        members: new Map([
          ['busy', { ...busy, agents: 2 }],
          ['warm', idle]
        ])
      })
    )
    expect(oneLeft.create).toEqual([])
    expect(oneLeft.delete).toEqual([])
    // A full pod: a warm pod is made.
    const full = planPoolPods(
      input({
        settings,
        agentsPerPod: 3,
        pods: [pod('busy')],
        members: new Map([['busy', { ...busy, agents: 3 }]])
      })
    )
    expect(full.create).toEqual([{ size: DEF, demand: null, volume: null }])
  })
  it('keeps min idle warm pods and creates them up to max pods', () => {
    const plan = planPoolPods(input({ settings: { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 2 } }))
    expect(plan.create).toEqual([
      { size: DEF, demand: null, volume: null },
      { size: DEF, demand: null, volume: null }
    ])
  })

  it('lets a start that fits take a warm pod and tops up a replacement', () => {
    const plan = planPoolPods(
      input({
        pods: [pod('a')],
        members: new Map([['a', idle]]),
        demands: [{ key: 'k', size: DEF, sinceMs: NOW, volume: null }]
      })
    )
    expect(plan.delete).toEqual([])
    expect(plan.create).toEqual([{ size: DEF, demand: null, volume: null }])
  })

  it('gives a bigger start its own pod and queues past max pods', () => {
    const settings = { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 0, maxPods: 2 }
    const plan = planPoolPods(
      input({
        settings,
        pods: [pod('a')],
        members: new Map([['a', busy]]),
        demands: [
          { key: 'big', size: BIG, sinceMs: NOW - 2 },
          { key: 'next', size: DEF, sinceMs: NOW - 1 }
        ].map((d) => ({ ...d, volume: null }))
      })
    )
    expect(plan.create).toEqual([{ size: BIG, demand: 'big', volume: null }])
    expect(plan.queued).toEqual(['next'])
  })

  it('frees a used default pod back to warm, and deletes a custom-sized or surplus one', () => {
    const plan = planPoolPods(
      input({
        pods: [
          pod('a', { used: true }),
          pod('b', { used: true }),
          pod('c', { size: BIG, used: true })
        ],
        members: new Map([
          ['a', idle],
          ['b', idle],
          ['c', idle]
        ])
      })
    )
    expect(plan.free).toEqual(['a'])
    expect(plan.delete.map((d) => d.name).sort()).toEqual(['b', 'c'])
    expect(plan.create).toEqual([])
  })

  it('never reuses a used pod with persistent storage (its volume is that workspace)', () => {
    const plan = planPoolPods(
      input({
        persistence: true,
        pods: [pod('a', { used: true, volume: 'a' })],
        members: new Map([['a', idle]])
      })
    )
    expect(plan.delete.map((d) => d.name)).toEqual(['a'])
    expect(plan.create).toEqual([{ size: DEF, demand: null, volume: 'new' }])
  })

  it('reattaches the volume a start asks for', () => {
    const plan = planPoolPods(
      input({
        persistence: true,
        settings: { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 0 },
        demands: [{ key: 'k', size: DEF, sinceMs: NOW, volume: 'pvc-1' }]
      })
    )
    expect(plan.create).toEqual([{ size: DEF, demand: 'k', volume: 'pvc-1' }])
  })

  it('reaps failed and never-joined pods, never running work, and waits out a pod without room', () => {
    const old = NOW - POD_JOIN_GRACE_MS - 1
    const plan = planPoolPods(
      input({
        settings: { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 0 },
        pods: [
          pod('failed', { phase: 'failed' }),
          pod('stuck', { phase: 'starting', createdAtMs: old }),
          pod('noroom', {
            phase: 'starting',
            createdAtMs: old,
            demand: 'waiting',
            problem: { kind: 'no-room', message: 'Insufficient cpu' }
          }),
          pod('silent-build', { used: true })
        ],
        members: new Map([['silent-build', busy]]),
        demands: [{ key: 'waiting', size: DEF, sinceMs: NOW, volume: null }]
      })
    )
    expect(plan.delete.map((d) => d.name).sort()).toEqual(['failed', 'stuck'])
  })

  it('keeps a finished worker kept open until the idle timeout, then frees its pod', () => {
    const plan = (sinceMs: number) =>
      planPoolPods(
        input({
          pods: [pod('a', { used: true })],
          members: new Map([['a', { ...idle, keptOpenSinceMs: sinceMs }]])
        })
      )
    const fresh = plan(NOW - 29 * 60_000)
    expect([fresh.delete, fresh.free]).toEqual([[], []])
    expect(fresh.status.busy).toBe(1)
    expect(plan(NOW - 31 * 60_000).free).toEqual(['a'])
  })

  it('deletes warm pods to make room for a start none of them fits', () => {
    const plan = planPoolPods(
      input({
        settings: { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 1, maxPods: 1 },
        pods: [pod('warm')],
        members: new Map([['warm', idle]]),
        demands: [{ key: 'big', size: BIG, sinceMs: NOW, volume: null }]
      })
    )
    expect(plan.delete.map((d) => d.name)).toEqual(['warm'])
    expect(plan.create).toEqual([{ size: BIG, demand: 'big', volume: null }])
    expect(plan.queued).toEqual([])
  })

  it('reaps a pod waiting for room once its start is gone, so it holds no place', () => {
    const plan = planPoolPods(
      input({
        settings: { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 0, maxPods: 1 },
        pods: [
          pod('pending', {
            phase: 'starting',
            size: BIG,
            demand: 'gone',
            problem: { kind: 'no-room', message: 'Insufficient cpu' }
          })
        ],
        demands: [{ key: 'now', size: DEF, sinceMs: NOW, volume: null }]
      })
    )
    expect(plan.delete.map((d) => d.name)).toEqual(['pending'])
    expect(plan.create).toEqual([{ size: DEF, demand: 'now', volume: null }])
  })

  it('waits out the join of a new pod on a kept volume whose old member left long ago', () => {
    const parked = { ...idle, connected: false, disconnectedSinceMs: NOW - 60 * 60_000 }
    const plan = (createdAtMs: number) =>
      planPoolPods(
        input({
          settings: { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 1 },
          persistence: true,
          pods: [pod('build-box-1', { phase: 'starting', volume: 'build-box-1', createdAtMs })],
          members: new Map([['build-box-1', parked]])
        })
      )
    expect(plan(NOW - 30_000).delete).toEqual([])
    expect(plan(NOW - POD_JOIN_GRACE_MS - 1).delete).toEqual([
      { name: 'build-box-1', reason: 'it never joined' }
    ])
  })

  it('with Auto agents per pod, makes a pod for a start instead of counting on a busy pod', () => {
    const plan = planPoolPods(
      input({
        settings: { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 0 },
        agentsPerPod: null,
        pods: [pod('build-box-1')],
        members: new Map([['build-box-1', busy]]),
        demands: [{ key: 'ci-job', size: DEF, sinceMs: NOW, volume: null }]
      })
    )
    expect(plan.create).toEqual([{ size: DEF, demand: 'ci-job', volume: null }])
  })

  it('counts a starting pod made for a start instead of making another', () => {
    const plan = planPoolPods(
      input({
        settings: { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 0 },
        pods: [pod('s', { phase: 'starting', size: BIG, demand: 'k' })],
        demands: [{ key: 'k', size: BIG, sinceMs: NOW, volume: null }]
      })
    )
    expect(plan.create).toEqual([])
  })
})

describe('podSizeForStart', () => {
  const needs = { cpu: 1, ramMib: 1536, diskMib: 1024 }
  it('uses the pool default unless the start asked, and never goes past the max', () => {
    expect(podSizeForStart(needs, {}, DEF, null)).toEqual(DEF)
    expect(
      podSizeForStart(
        { cpu: 8, ramMib: 16_384, diskMib: 1024 },
        { cpu: 'explicit', ram: 'explicit' },
        DEF,
        BIG
      )
    ).toEqual({ cpu: 4, memoryMib: 8704, ephemeralMib: 10240 })
    expect(podSizeForStart(needs, { ram: 'observed', cpu: 'explicit' }, DEF, null)).toEqual({
      cpu: 1,
      memoryMib: 2048,
      ephemeralMib: 10240
    })
  })
  it('reuses a free kept volume before making one, never a mounted or awaited one', () => {
    // vol-a is mounted by a warm pod being made: the first fresh start takes that pod.
    const plan = planPoolPods(
      input({
        settings: { ...DEFAULT_ON_DEMAND_SETTINGS, minIdle: 0, maxPods: 5 },
        persistence: true,
        pods: [pod('vol-a', { volume: 'vol-a', phase: 'starting' })],
        demands: [
          { key: 's1', size: DEF, sinceMs: NOW - 3, volume: 'vol-b' },
          { key: 's2', size: DEF, sinceMs: NOW - 2, volume: null },
          { key: 's3', size: DEF, sinceMs: NOW - 1, volume: null }
        ],
        freeVolumes: ['vol-a', 'vol-b', 'vol-c']
      })
    )
    expect(plan.create.map((c) => [c.demand, c.volume])).toEqual([
      ['s1', 'vol-b'],
      ['s3', 'vol-c']
    ])
  })
})

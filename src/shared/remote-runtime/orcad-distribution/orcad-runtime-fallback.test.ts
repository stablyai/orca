import { expect, it } from 'vitest'
import {
  emptyOrcadRuntimeFallbackState,
  mayMoveOrcadToBun,
  mayRunOrcadOnBun,
  orcadSlotToRun,
  parseOrcadRuntimeFallbackState,
  recordOrcadBunFailure,
  withOrcadRuntimePair,
  type OrcadRuntimeFallbackState
} from './orcad-runtime-fallback'

const version = (build: number, runtime: 'a' | 'b'): string =>
  `0.1.0+${runtime}${build.toString(16).padStart(11, '0')}`
const bun = (build: number): string => version(build, 'b')
const node = (build: number): string => version(build, 'a')

/** Every step passes through the file, as separate processes would see it. */
const saved = (state: OrcadRuntimeFallbackState): OrcadRuntimeFallbackState => {
  const read = parseOrcadRuntimeFallbackState(JSON.stringify(state))
  expect(read).toEqual(state)
  return read ?? emptyOrcadRuntimeFallbackState()
}

function seeded(seed: number): (below: number) => number {
  let x = seed
  return (below) => {
    x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff
    return (x >>> 8) % below
  }
}

it('never returns to a Bun version that failed, and always leaves it for the Node slot of the same build', () => {
  let switches = 0
  for (let seed = 1; seed <= 300; seed += 1) {
    const pick = seeded(seed)
    let state = emptyOrcadRuntimeFallbackState()
    let active = node(0)
    let build = 0
    let now = 1_000_000
    const failedBuns = new Set<string>()
    for (let step = 0; step < 60; step += 1) {
      now += pick(10) * 60_000
      switch (pick(4)) {
        case 0: {
          build += 1
          const offered = `1.${Math.floor(build / 4)}.0`
          if (mayRunOrcadOnBun(state, offered)) {
            expect(failedBuns).not.toContain(offered)
            state = saved(
              withOrcadRuntimePair(
                state,
                { bun: bun(build), node: node(build), bunRuntime: offered },
                [active]
              )
            )
            // An update may be staged and never activated; the serving slot must keep its way back.
            active = pick(3) === 0 ? active : bun(build)
          } else {
            active = node(build)
          }
          break
        }
        case 1:
        case 2: {
          const before = state
          state = saved(
            recordOrcadBunFailure(
              state,
              active,
              pick(4) === 0
                ? { kind: 'conclusive', reason: 'hung\nlog tail' }
                : { kind: 'crash', reason: 'SIGSEGV', uptimeMs: pick(2) * 600_000 },
              now
            )
          )
          if (active.includes('+a')) {
            expect(state).toEqual(before)
          }
          break
        }
        default:
          // The switch: repeated, or cut short before the record moved, it names one slot.
          if (pick(2) === 0) {
            active = orcadSlotToRun(state, active)
          }
      }
      const run = orcadSlotToRun(state, active)
      expect(orcadSlotToRun(state, run)).toBe(run)
      if (state.failed) {
        failedBuns.add(state.failed.bunRuntime)
        expect(state.failed.reason).not.toContain('log tail')
      }
      const pair = state.pairs.find((candidate) => candidate.bun === active)
      if (active.includes('+b')) {
        expect(pair?.node).toBe(active.replace('+b', '+a'))
      }
      if (pair && state.failed?.bunRuntime === pair.bunRuntime) {
        expect(run).toBe(pair.node)
        switches += 1
      } else {
        expect(run).toBe(active)
      }
    }
  }
  expect(switches).toBeGreaterThan(300)
})

it('leaves Bun after two crashes near startup or three within fifteen minutes, and not before', () => {
  const pair = { bun: bun(1), node: node(1), bunRuntime: '1.5.0' }
  const after = (crashes: [minute: number, uptimeMinutes: number][]): string =>
    orcadSlotToRun(
      crashes.reduce(
        (state, [minute, uptime]) =>
          saved(
            recordOrcadBunFailure(
              state,
              pair.bun,
              { kind: 'crash', reason: 'SIGSEGV', uptimeMs: uptime * 60_000 },
              minute * 60_000
            )
          ),
        withOrcadRuntimePair(emptyOrcadRuntimeFallbackState(), pair, [])
      ),
      pair.bun
    )
  expect(after([[0, 1]])).toBe(pair.bun)
  expect(
    after([
      [0, 1],
      [1, 1]
    ])
  ).toBe(pair.node)
  expect(
    after([
      [0, 60],
      [5, 5]
    ])
  ).toBe(pair.bun)
  expect(
    after([
      [0, 60],
      [5, 5],
      [10, 5]
    ])
  ).toBe(pair.node)
  expect(
    after([
      [0, 1],
      [20, 1],
      [40, 1],
      [60, 1]
    ])
  ).toBe(pair.bun)
})

it('keeps desktops from moving a host back to a build it was moved off, without blocking its fallback', () => {
  const pair = { bun: bun(1), node: node(1), bunRuntime: '1.5.0' }
  const left = saved({
    ...withOrcadRuntimePair(emptyOrcadRuntimeFallbackState(), pair, []),
    left: pair.bun
  })
  expect(mayMoveOrcadToBun(left, pair)).toBe(false)
  expect(mayMoveOrcadToBun(left, { bun: bun(2), bunRuntime: '1.5.0' })).toBe(true)
  // The move may still be waiting for a chat, so the marked build can be the one that crashes.
  expect(orcadSlotToRun(left, pair.bun)).toBe(pair.bun)
  const failed = saved(
    recordOrcadBunFailure(left, pair.bun, { kind: 'conclusive', reason: 'stopped' }, 1)
  )
  expect(orcadSlotToRun(failed, pair.bun)).toBe(pair.node)
  // A damaged mark must not make the record unreadable: that would lose the pair and the way back.
  const damaged = parseOrcadRuntimeFallbackState(JSON.stringify({ ...left, left: 5 }))
  expect(damaged?.pairs).toEqual([pair])
})

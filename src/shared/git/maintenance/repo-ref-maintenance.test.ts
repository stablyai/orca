import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PACK_REPACK_COOLDOWN_MS } from './repo-pack-index-maintenance-policy'
import { RepoRefMaintenance } from './repo-ref-maintenance'

describe('RepoRefMaintenance pack-index admission', () => {
  let tempDir: string | null = null

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
      tempDir = null
    }
  })

  it('runs pack-index maintenance while agents are working, and defers pack-refs until idle', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let agentsWorking = true
    let packIndexBusy = false
    let packIndexCalls = 0
    let packRefsCalls = 0
    const outcomes: unknown[] = []

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => packIndexBusy || agentsWorking,
      isPackIndexBusy: () => packIndexBusy,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1,
      observe: (attempt) =>
        attempt({
          setAttribute: (key, value) => {
            if (key === 'repo.maintenance_outcome') {
              outcomes.push(value)
            }
          }
        })
    })

    const refsDir = tempDir
    maintenance.arm({
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      maintainPackIndex: async () => {
        packIndexCalls += 1
        return 'written'
      },
      packRefs: async () => {
        packRefsCalls += 1
      }
    })

    // While pack-index itself is busy (e.g. battery/quitting), neither phase runs.
    packIndexBusy = true
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(packIndexCalls).toBe(0)
    expect(packRefsCalls).toBe(0)

    // Once only agents are working, pack-index runs while pack-refs remains deferred.
    packIndexBusy = false
    await vi.advanceTimersByTimeAsync(2_000)
    await maintenance.whenAttemptSettled()
    expect(packIndexCalls).toBe(1)
    expect(packRefsCalls).toBe(0)
    expect(outcomes).toContain('index_only')

    // Once agents go idle, the pending pack-refs pass completes.
    agentsWorking = false
    await vi.advanceTimersByTimeAsync(4_000)
    await maintenance.whenAttemptSettled()
    expect(packRefsCalls).toBe(1)

    maintenance.dispose()
  })

  it('defers geometric repack while agents work, runs it before MIDX once idle, and skips duplicate MIDX write', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let agentsWorking = true
    const order: string[] = []

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => agentsWorking,
      isPackIndexBusy: () => false,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1
    })

    const refsDir = tempDir
    const target = {
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      repackPacks: async () => {
        order.push('repack')
        return 'repacked' as const
      },
      maintainPackIndex: async () => {
        order.push('midx')
        return 'written' as const
      },
      packRefs: async () => {
        order.push('pack-refs')
      }
    }

    // Busy: MIDX runs safely while repack and pack-refs stay deferred.
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(order).toEqual(['midx'])

    // Idle: repack runs and refreshes MIDX, then pack-refs runs without a duplicate MIDX write.
    agentsWorking = false
    await vi.advanceTimersByTimeAsync(2_000)
    await maintenance.whenAttemptSettled()
    expect(order).toEqual(['midx', 'repack', 'pack-refs'])

    // Re-arming after repack cooldown runs repack before MIDX when idle, skipping duplicate MIDX.
    await vi.advanceTimersByTimeAsync(PACK_REPACK_COOLDOWN_MS)
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(order).toEqual(['midx', 'repack', 'pack-refs', 'repack'])

    maintenance.dispose()
  })
})

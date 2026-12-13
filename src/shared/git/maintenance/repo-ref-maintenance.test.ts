import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS,
  PACK_REPACK_COOLDOWN_MS,
  PACK_REPACK_FAILURE_COOLDOWN_MS
} from './repo-pack-index-maintenance-policy'
import { REF_MAINTENANCE_ATTEMPT_DEADLINE_MS } from './repo-ref-maintenance-policy'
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

  it('still runs pack-refs when the pack-index probe times out, and retries MIDX after the 30m failure cooldown', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let packIndexCalls = 0
    let packRefsCalls = 0

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => false,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1
    })

    const refsDir = tempDir
    const target = {
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      maintainPackIndex: async () => {
        packIndexCalls += 1
        return packIndexCalls === 1 ? ('probe_timed_out' as const) : ('written' as const)
      },
      packRefs: async () => {
        packRefsCalls += 1
      }
    }

    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()

    // Probe timeout must NOT starve pack-refs on the same attempt.
    expect(packIndexCalls).toBe(1)
    expect(packRefsCalls).toBe(1)

    // Re-arming after the 30m failure cooldown retries MIDX (rather than waiting 6h as protected).
    await vi.advanceTimersByTimeAsync(PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS)
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(packIndexCalls).toBe(2)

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

  it('falls back to MIDX when geometric repack fails and cools repack down for 24h', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let repackCalls = 0
    let midxCalls = 0

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => false,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1
    })

    const refsDir = tempDir
    const target = {
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      repackPacks: async () => {
        repackCalls += 1
        return repackCalls === 1 ? ('failed' as const) : ('repacked' as const)
      },
      maintainPackIndex: async () => {
        midxCalls += 1
        return 'written' as const
      },
      packRefs: async () => {}
    }

    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(1)
    expect(midxCalls).toBe(1)

    // Still in 24h failure cooldown after 6h.
    vi.setSystemTime(Date.now() + PACK_REPACK_COOLDOWN_MS)
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(1)
    expect(midxCalls).toBe(2)

    // After full 24h failure cooldown, repack retries.
    vi.setSystemTime(Date.now() + PACK_REPACK_FAILURE_COOLDOWN_MS - PACK_REPACK_COOLDOWN_MS)
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(2)

    maintenance.dispose()
  })

  it('preserves the 24h repack failure cooldown even when a new arm supersedes the in-flight attempt', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let repackCalls = 0

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => false,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1
    })

    const refsDir = tempDir
    const target = {
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      repackPacks: async () => {
        repackCalls += 1
        // Supersede the in-flight attempt before reporting failure.
        maintenance.arm(target)
        return 'failed' as const
      },
      packRefs: async () => {}
    }

    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(1)

    // The superseding arm must NOT retry repack before the 24h failure cooldown expires.
    await vi.advanceTimersByTimeAsync(PACK_REPACK_COOLDOWN_MS)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(1)

    maintenance.dispose()
  })

  it('does not run packRefs early when repack defers while refs are on cooldown, and retries repack', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let repackCalls = 0
    let packRefCalls = 0
    let midxCalls = 0

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => false,
      isPackIndexBusy: () => false,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1
    })

    const refsDir = tempDir
    const target = {
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      maintainPackIndex: async () => {
        midxCalls += 1
        return 'written' as const
      },
      repackPacks: async () => {
        repackCalls += 1
        if (repackCalls === 1) {
          return 'repacked_unindexed' as const
        }
        return repackCalls === 2 ? ('deferred' as const) : ('repacked' as const)
      },
      packRefs: async () => {
        packRefCalls += 1
      }
    }

    // First run: repacked_unindexed leaves MIDX unpostponed so MIDX repairs immediately in the same attempt; packRefs runs once (12h cooldown).
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(1)
    expect(midxCalls).toBe(1)
    expect(packRefCalls).toBe(1)

    // 6h later: repack is due again, refs are still on 12h cooldown; repack returns deferred -> packRefs must NOT run early, and repack retries.
    vi.setSystemTime(Date.now() + PACK_REPACK_COOLDOWN_MS)
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(2)
    expect(packRefCalls).toBe(1)

    // Deferred repack backs off and retries shortly after without running packRefs early.
    await vi.advanceTimersByTimeAsync(2_000)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(3)
    expect(packRefCalls).toBe(1)

    maintenance.dispose()
  })

  it('retries deferred repack after settling due refs and repairs repacked_unindexed despite an earlier MIDX cooldown', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let busy = true
    let repackCalls = 0
    let midxCalls = 0
    let packRefCalls = 0

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => busy,
      isPackIndexBusy: () => false,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1
    })

    const refsDir = tempDir
    const target = {
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      maintainPackIndex: async () => {
        midxCalls += 1
        return 'written' as const
      },
      repackPacks: async () => {
        repackCalls += 1
        if (repackCalls === 1) {
          return 'deferred' as const
        }
        return 'repacked_unindexed' as const
      },
      packRefs: async () => {
        packRefCalls += 1
      }
    }

    // While busy, MIDX runs and sets its 1h cooldown; idle phases defer.
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(midxCalls).toBe(1)
    expect(repackCalls).toBe(0)

    // Go idle while refs are due: repack returns deferred -> refs settle -> deferred repack MUST still retry!
    busy = false
    await vi.advanceTimersByTimeAsync(2_000)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(1)
    expect(packRefCalls).toBe(1)

    // Retry fires and returns repacked_unindexed -> clears the earlier 1h MIDX cooldown so MIDX repairs immediately!
    await vi.advanceTimersByTimeAsync(4_000)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(2)
    expect(midxCalls).toBe(2)

    maintenance.dispose()
  })

  it('rearms promisor MIDX repair after attempt-deadline completion or failed repair, and avoids 24h penalty on pre-spawn deadline deferral', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let repackCalls = 0
    let midxCalls = 0
    let optOutCalls = 0

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => false,
      isPackIndexBusy: () => false,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1
    })

    const refsDir = tempDir
    const target = {
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      isOptedOut: async (signal: AbortSignal) => {
        optOutCalls += 1
        // Attempt 3: expire on deadline during initial config admission before runPackPhases!
        if (optOutCalls === 3) {
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true })
          )
        }
        return false
      },
      maintainPackIndex: async (signal: AbortSignal) => {
        midxCalls += 1
        if (midxCalls === 1) {
          // Attempt 4: standalone repair expires on deadline during MIDX admission -> must still retry!
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true })
          )
          return 'deferred' as const
        }
        return midxCalls === 2 ? ('failed' as const) : ('written' as const)
      },
      repackPacks: async (signal: AbortSignal) => {
        repackCalls += 1
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true })
        )
        return repackCalls === 1 ? ('deferred' as const) : ('repacked_unindexed' as const)
      },
      packRefs: async () => {}
    }

    // Attempt 1: pre-spawn deadline deferral must NOT incur 24h repack penalty and must retry.
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000 + REF_MAINTENANCE_ATTEMPT_DEADLINE_MS)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(1)

    // Attempt 2 retries shortly after and finishes past deadline with repacked_unindexed -> rearms MIDX repair with backoff.
    await vi.advanceTimersByTimeAsync(2_000 + REF_MAINTENANCE_ATTEMPT_DEADLINE_MS)
    await maintenance.whenAttemptSettled()
    expect(repackCalls).toBe(2)
    expect(midxCalls).toBe(0)

    // Attempt 3 expires during initial config admission before runPackPhases -> must STILL keep pending repair timer!
    await vi.advanceTimersByTimeAsync(4_000 + REF_MAINTENANCE_ATTEMPT_DEADLINE_MS)
    await maintenance.whenAttemptSettled()
    expect(optOutCalls).toBe(3)
    expect(midxCalls).toBe(0)

    // Attempt 4 runs standalone MIDX repair, which expires on deadline during MIDX admission -> must NOT drop pending repair!
    await vi.advanceTimersByTimeAsync(8_000 + REF_MAINTENANCE_ATTEMPT_DEADLINE_MS)
    await maintenance.whenAttemptSettled()
    expect(midxCalls).toBe(1)

    // Attempt 5 retries and fails (30m failure backoff), then Attempt 6 succeeds automatically after 30m!
    await vi.advanceTimersByTimeAsync(16_000)
    await maintenance.whenAttemptSettled()
    expect(midxCalls).toBe(2)

    await vi.advanceTimersByTimeAsync(PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS)
    await maintenance.whenAttemptSettled()
    expect(midxCalls).toBe(3)

    maintenance.dispose()
  })

  it('runs severe repack while a repo agent is active, defers moderate fragmentation without clean cooldown, and keeps hard busy gated', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let repoAgentBusy = true
    let hardBusy = false
    let severeReady = false
    const calls: string[] = []

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => hardBusy,
      isPackIndexBusy: () => hardBusy,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1
    })

    const refsDir = tempDir
    maintenance.arm({
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      isAgentBusy: () => repoAgentBusy,
      repackPacks: async () => {
        calls.push('repack-normal')
        return 'repacked' as const
      },
      repackSeverePacks: async () => {
        calls.push(severeReady ? 'repack-severe-run' : 'repack-severe-defer')
        return severeReady ? ('repacked' as const) : ('deferred' as const)
      },
      maintainPackIndex: async () => {
        calls.push('midx')
        return 'written' as const
      },
      packRefs: async () => {
        calls.push('pack-refs')
      }
    })

    // Hard busy (battery/quit/worktree op): nothing runs, not even severe repack.
    hardBusy = true
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(calls).toEqual([])

    // Agent active on this repo + moderate fragmentation (128..511): severe probe defers without 6h cooldown; MIDX runs.
    hardBusy = false
    await vi.advanceTimersByTimeAsync(2_000)
    await maintenance.whenAttemptSettled()
    expect(calls).toEqual(['repack-severe-defer', 'midx'])

    // Fragmentation crosses >= 512 while agent is STILL active: severe fallback repacks immediately!
    severeReady = true
    await vi.advanceTimersByTimeAsync(4_000)
    await maintenance.whenAttemptSettled()
    expect(calls).toEqual(['repack-severe-defer', 'midx', 'repack-severe-run'])

    // Agent goes idle / pseudo-inactive -> pending pack-refs finishes cleanly.
    repoAgentBusy = false
    await vi.advanceTimersByTimeAsync(8_000)
    await maintenance.whenAttemptSettled()
    expect(calls).toEqual(['repack-severe-defer', 'midx', 'repack-severe-run', 'pack-refs'])

    maintenance.dispose()
  })
})

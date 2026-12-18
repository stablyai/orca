import { describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdaterSnapshot,
  type RemoteServerUpdateSupport
} from '../host-catalog/remote-server-update'
import type { PublicKnownRuntimeEnvironment } from '../host-catalog/runtime-environments'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type { UpdateStatus } from '../../updater/update-status-types'
import {
  inspectRemoteServerUpdate,
  runRemoteServerUpdate
} from './remote-server-update-coordinator'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdateTiming,
  RemoteServerUpdateTransport
} from './remote-server-update-entry'
import {
  downloadRemoteServerUpdate,
  installRemoteServerUpdate
} from './remote-server-update-stages'
import {
  pollRemoteServerUpdater,
  RemoteServerUpdaterStatusError
} from './remote-server-updater-polling'

const SUPPORT: RemoteServerUpdateSupport = {
  installMode: 'interactive',
  automatic: true,
  reason: 'available'
}

const ENVIRONMENT: PublicKnownRuntimeEnvironment = {
  id: 'env_1',
  name: 'Server 1',
  createdAt: 1,
  updatedAt: 1,
  pairingRevision: 1,
  lastUsedAt: null,
  runtimeId: 'rt_1',
  endpoints: [],
  preferredEndpointId: 'ws-env_1'
}

const RUNTIME_STATUS: RuntimeStatus = {
  runtimeId: 'rt_1',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  protocolVersion: 1,
  appVersion: '2.0.0',
  liveTabCount: 0,
  liveLeafCount: 0,
  capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY],
  remoteUpdateSupport: SUPPORT
}

const BASE_ENTRY: RemoteServerUpdateEntry = {
  environmentId: ENVIRONMENT.id,
  name: ENVIRONMENT.name,
  phase: 'available',
  currentVersion: '2.0.0',
  targetVersion: '2.1.0',
  progress: null,
  runtimeId: 'rt_1',
  liveTabCount: 0,
  liveLeafCount: 0,
  support: SUPPORT,
  error: null
}

const FULL_BUDGET: RemoteServerUpdateTiming = {
  operationTimeoutMs: 10 * 60 * 1000,
  reconnectTimeoutMs: 180_000,
  pollIntervalMs: 500
}

const snapshot = (
  status: UpdateStatus,
  extra?: Partial<RemoteServerUpdaterSnapshot>
): RemoteServerUpdaterSnapshot => ({
  appVersion: '2.0.0',
  runtimeId: 'rt_1',
  support: SUPPORT,
  status,
  ...extra
})

function createClockedTransport(overrides: Partial<RemoteServerUpdateTransport> = {}) {
  let clock = 0
  const waits: number[] = []
  const wait = vi.fn(async (ms: number) => {
    waits.push(ms)
    clock += ms
  })
  const download = vi.fn(async () =>
    snapshot({ state: 'downloading', version: '2.1.0', percent: 0 })
  )
  const getUpdaterStatus = vi.fn(async () => snapshot({ state: 'idle' }))
  const transport: RemoteServerUpdateTransport = {
    getRuntimeStatus: vi.fn(async () => RUNTIME_STATUS),
    getUpdaterStatus,
    check: vi.fn(async () => snapshot({ state: 'idle' })),
    download,
    install: vi.fn(async () => {
      throw new Error('should not install')
    }),
    wait,
    now: () => clock,
    ...overrides
  }
  return {
    transport,
    wait,
    waits,
    download,
    getUpdaterStatus,
    now: () => clock,
    advance: (ms: number) => {
      clock += ms
    }
  }
}

describe('pollRemoteServerUpdater', () => {
  it('clamps each RPC timeout and wait to the remaining operation budget', async () => {
    const { transport, waits, now } = createClockedTransport()
    const timeouts: (number | undefined)[] = []
    const getUpdaterStatus = vi.fn(async (_envId: string, timeoutMs?: number) => {
      timeouts.push(timeoutMs)
      return snapshot({ state: 'checking' })
    })

    await expect(
      pollRemoteServerUpdater(
        ENVIRONMENT.id,
        { getUpdaterStatus, wait: transport.wait, now },
        { operationTimeoutMs: 1_200, pollIntervalMs: 500 },
        (s) => s.status.state !== 'checking',
        () => undefined
      )
    ).rejects.toThrow('remote_update_updater_timeout')

    expect(timeouts).toEqual([1_200, 700, 200])
    expect(waits).toEqual([500, 500, 200])
    expect(getUpdaterStatus).toHaveBeenCalledTimes(3)
    expect(now()).toBe(1_200)
  })

  it('caps per-RPC timeout at 15s and skips trailing wait when an RPC exhausts the budget', async () => {
    const { transport, waits, now, advance } = createClockedTransport()
    const timeouts: (number | undefined)[] = []
    const getUpdaterStatus = vi.fn(async (_envId: string, timeoutMs?: number) => {
      timeouts.push(timeoutMs)
      advance(timeouts.length === 1 ? 19_100 : 400)
      return snapshot({ state: 'checking' })
    })

    await expect(
      pollRemoteServerUpdater(
        ENVIRONMENT.id,
        { getUpdaterStatus, wait: transport.wait, now },
        { operationTimeoutMs: 20_000, pollIntervalMs: 500 },
        (s) => s.status.state !== 'checking',
        () => undefined
      )
    ).rejects.toThrow('remote_update_updater_timeout')

    expect(timeouts).toEqual([15_000, 400])
    expect(waits).toEqual([500])
    expect(now()).toBe(20_000)
  })

  it('terminates immediately on cancellation during wait or status read without extra polls', async () => {
    const waitCancelStatus = vi.fn(async () => snapshot({ state: 'checking' }))
    const waitReject = vi.fn(async () => {
      throw new Error('host_removed')
    })

    await expect(
      pollRemoteServerUpdater(
        ENVIRONMENT.id,
        { getUpdaterStatus: waitCancelStatus, wait: waitReject, now: () => 0 },
        FULL_BUDGET,
        (s) => s.status.state !== 'checking',
        () => undefined
      )
    ).rejects.toThrow('host_removed')

    expect(waitCancelStatus).toHaveBeenCalledTimes(1)
    expect(waitReject).toHaveBeenCalledTimes(1)

    const { transport, wait, now } = createClockedTransport()
    const supersededStatus = vi
      .fn()
      .mockResolvedValueOnce(snapshot({ state: 'checking' }))
      .mockRejectedValueOnce(new Error('Superseded'))

    await expect(
      pollRemoteServerUpdater(
        ENVIRONMENT.id,
        { getUpdaterStatus: supersededStatus, wait: transport.wait, now },
        FULL_BUDGET,
        (s) => s.status.state !== 'checking',
        () => undefined
      )
    ).rejects.toThrow('Superseded')

    expect(supersededStatus).toHaveBeenCalledTimes(2)
    expect(wait).toHaveBeenCalledTimes(1)
  })

  it('propagates updater error snapshots immediately', async () => {
    const wait = vi.fn(async () => undefined)
    await expect(
      pollRemoteServerUpdater(
        ENVIRONMENT.id,
        {
          getUpdaterStatus: async () =>
            snapshot({ state: 'error', message: 'Check failed', failurePhase: 'download' }),
          wait,
          now: () => 0
        },
        FULL_BUDGET,
        (s) => s.status.state !== 'checking',
        () => undefined
      )
    ).rejects.toThrow(RemoteServerUpdaterStatusError)

    expect(wait).not.toHaveBeenCalled()
  })
})

describe('inspectRemoteServerUpdate bounded idle polling', () => {
  it('reports nothing with zero polls when check returns a standing idle or not-available reply', async () => {
    for (const standing of [{ state: 'idle' } as const, { state: 'not-available' } as const]) {
      const { transport, wait, getUpdaterStatus } = createClockedTransport({
        check: vi.fn(async () => snapshot(standing))
      })

      const entry = await inspectRemoteServerUpdate(
        ENVIRONMENT,
        '2.1.0',
        transport,
        { includePrerelease: true },
        FULL_BUDGET
      )

      expect(entry).toMatchObject({ phase: 'current', targetVersion: '2.0.0', error: null })
      expect(getUpdaterStatus).not.toHaveBeenCalled()
      expect(wait).not.toHaveBeenCalled()
    }
  })

  it('offers the target version instead of current when check returns or settles to downloading or downloaded', async () => {
    const offers = [
      { state: 'downloading', version: '2.1.0', percent: 50 } as const,
      { state: 'downloaded', version: '2.1.0' } as const
    ]
    for (const offer of offers) {
      const standing = createClockedTransport({ check: vi.fn(async () => snapshot(offer)) })
      const standingEntry = await inspectRemoteServerUpdate(
        ENVIRONMENT,
        '2.1.0',
        standing.transport,
        { includePrerelease: false },
        FULL_BUDGET
      )
      expect(standingEntry).toMatchObject({
        phase: 'available',
        targetVersion: '2.1.0',
        error: null
      })
      expect(standing.getUpdaterStatus).not.toHaveBeenCalled()

      const polledStatus = vi
        .fn()
        .mockResolvedValueOnce(snapshot({ state: 'checking' }))
        .mockResolvedValue(snapshot(offer))
      const polled = createClockedTransport({
        check: vi.fn(async () => snapshot({ state: 'checking', userInitiated: true })),
        getUpdaterStatus: polledStatus
      })
      const polledEntry = await inspectRemoteServerUpdate(
        ENVIRONMENT,
        '2.1.0',
        polled.transport,
        { includePrerelease: false },
        FULL_BUDGET
      )
      expect(polledEntry).toMatchObject({ phase: 'available', targetVersion: '2.1.0', error: null })
      expect(polledStatus).toHaveBeenCalledTimes(2)
      expect(polled.wait).toHaveBeenCalledTimes(1)
    }
  })

  it('ends polling on the first non-checking idle snapshot and reports nothing', async () => {
    const getUpdaterStatus = vi
      .fn()
      .mockResolvedValueOnce(snapshot({ state: 'checking' }))
      .mockResolvedValue(snapshot({ state: 'idle' }))
    const { transport, wait } = createClockedTransport({
      check: vi.fn(async () => snapshot({ state: 'checking', userInitiated: true })),
      getUpdaterStatus
    })

    const entry = await inspectRemoteServerUpdate(
      ENVIRONMENT,
      '2.1.0',
      transport,
      { includePrerelease: false },
      FULL_BUDGET
    )

    expect(entry).toMatchObject({ phase: 'current', targetVersion: '2.0.0', error: null })
    expect(getUpdaterStatus).toHaveBeenCalledTimes(2)
    expect(wait).toHaveBeenCalledTimes(1)
  })

  it('continues polling through checking until an available release arrives', async () => {
    const getUpdaterStatus = vi
      .fn()
      .mockResolvedValueOnce(snapshot({ state: 'checking' }))
      .mockResolvedValueOnce(snapshot({ state: 'available', version: '2.1.0', changelog: null }))
    const { transport } = createClockedTransport({
      check: vi.fn(async () => snapshot({ state: 'checking', userInitiated: true })),
      getUpdaterStatus
    })

    const entry = await inspectRemoteServerUpdate(
      ENVIRONMENT,
      '2.1.0',
      transport,
      { includePrerelease: false },
      FULL_BUDGET
    )

    expect(entry).toMatchObject({ phase: 'available', targetVersion: '2.1.0' })
    expect(getUpdaterStatus).toHaveBeenCalledTimes(2)
  })

  it('stops check polling immediately when superseded during a poll', async () => {
    const getUpdaterStatus = vi
      .fn()
      .mockResolvedValueOnce(snapshot({ state: 'checking' }))
      .mockRejectedValueOnce(new Error('Superseded'))
    const { transport, wait } = createClockedTransport({
      check: vi.fn(async () => snapshot({ state: 'checking', userInitiated: true })),
      getUpdaterStatus
    })

    const entry = await inspectRemoteServerUpdate(
      ENVIRONMENT,
      '2.1.0',
      transport,
      { includePrerelease: false },
      FULL_BUDGET
    )

    expect(entry).toMatchObject({ phase: 'failed', error: 'Superseded' })
    expect(getUpdaterStatus).toHaveBeenCalledTimes(2)
    expect(wait).toHaveBeenCalledTimes(1)
  })
})

describe('inspectRemoteServerUpdate offer without a check', () => {
  it('offers only targets with a server build unless the desktop deploys over SSH', async () => {
    const hourly = '1.4.316-hourly.202612181100'
    const inspect = (clientVersion: string, environment = ENVIRONMENT, appVersion = '1.4.300') =>
      inspectRemoteServerUpdate(
        environment,
        clientVersion,
        createClockedTransport({
          getRuntimeStatus: vi.fn(async () => ({ ...RUNTIME_STATUS, appVersion })),
          getManagedStatus: vi.fn(),
          updateManaged: vi.fn()
        }).transport
      )
    const sshManaged = {
      ...ENVIRONMENT,
      orcadDeployment: { sshTargetId: 't', sshTargetGeneration: 1, localPort: 1, remotePort: 2 }
    }

    expect(await inspect(hourly)).toMatchObject({ phase: 'current', targetVersion: '1.4.300' })
    expect(await inspect('1.4.316')).toMatchObject({ phase: 'available', targetVersion: '1.4.316' })
    expect(await inspect(hourly, sshManaged)).toMatchObject({
      phase: 'available',
      targetVersion: hourly
    })
    // An unknown server version is never called up to date.
    expect((await inspect(hourly, ENVIRONMENT, '')).phase).not.toBe('current')
  })
})

describe('downloadRemoteServerUpdate bounded idle polling', () => {
  it('fails immediately with zero polls when check returns a standing idle reply', async () => {
    const { transport, wait, download, getUpdaterStatus } = createClockedTransport({
      check: vi.fn(async () => snapshot({ state: 'idle' }))
    })

    const entry = await downloadRemoteServerUpdate(BASE_ENTRY, transport, () => undefined, {
      timing: FULL_BUDGET
    })

    expect(entry).toMatchObject({ phase: 'failed', error: 'remote_update_status_unavailable' })
    expect(getUpdaterStatus).toHaveBeenCalledTimes(1)
    expect(download).not.toHaveBeenCalled()
    expect(wait).not.toHaveBeenCalled()
  })

  it('ends check polling on the first idle snapshot instead of exhausting the operation budget', async () => {
    const getUpdaterStatus = vi
      .fn()
      .mockResolvedValueOnce(snapshot({ state: 'idle' }))
      .mockResolvedValueOnce(snapshot({ state: 'checking' }))
      .mockResolvedValue(snapshot({ state: 'idle' }))
    const { transport, wait, download } = createClockedTransport({
      check: vi.fn(async () => snapshot({ state: 'checking', userInitiated: true })),
      getUpdaterStatus
    })

    const entry = await downloadRemoteServerUpdate(BASE_ENTRY, transport, () => undefined, {
      timing: FULL_BUDGET
    })

    expect(entry).toMatchObject({ phase: 'failed', error: 'remote_update_status_unavailable' })
    expect(getUpdaterStatus).toHaveBeenCalledTimes(3)
    expect(download).not.toHaveBeenCalled()
    expect(wait).toHaveBeenCalledTimes(1)
  })

  it('still completes a legitimate async check and download with clamped poll timeouts', async () => {
    const timeouts: (number | undefined)[] = []
    const responses = [
      snapshot({ state: 'idle' }),
      snapshot({ state: 'checking' }),
      snapshot({ state: 'available', version: '2.1.0', changelog: null }),
      snapshot({ state: 'downloading', version: '2.1.0', percent: 40 }),
      snapshot({ state: 'downloaded', version: '2.1.0' })
    ]
    const getUpdaterStatus = vi.fn(async (_envId: string, timeoutMs?: number) => {
      timeouts.push(timeoutMs)
      return responses.shift()!
    })
    const { transport, download } = createClockedTransport({
      check: vi.fn(async () => snapshot({ state: 'checking', userInitiated: true })),
      getUpdaterStatus
    })
    const progresses: (number | null)[] = []

    const entry = await downloadRemoteServerUpdate(
      BASE_ENTRY,
      transport,
      (next) => {
        if (next.phase === 'downloading') {
          progresses.push(next.progress)
        }
      },
      { timing: { operationTimeoutMs: 5_000, reconnectTimeoutMs: 180_000, pollIntervalMs: 500 } }
    )

    expect(entry).toMatchObject({ phase: 'downloaded', targetVersion: '2.1.0' })
    expect(download).toHaveBeenCalledTimes(1)
    expect(progresses).toEqual([0, 40])
    expect(timeouts).toEqual([undefined, 5_000, 4_500, 5_000, 4_500])
  })
})

describe('stale Retry runtimeId fencing', () => {
  const noop = () => {}
  const opts = { timing: FULL_BUDGET }
  const failed = (over?: Partial<RemoteServerUpdateEntry>): RemoteServerUpdateEntry => ({
    ...BASE_ENTRY,
    phase: 'failed',
    error: 'Prior download error',
    ...over
  })
  const makeRun = (
    statuses: RemoteServerUpdaterSnapshot[],
    over?: Partial<RemoteServerUpdateTransport>
  ) => {
    const queue = [...statuses]
    return createClockedTransport({
      getRuntimeStatus: vi.fn(async () => ({
        ...RUNTIME_STATUS,
        runtimeId: 'rt_2',
        appVersion: '2.1.0'
      })),
      getUpdaterStatus: vi.fn(async () => queue.shift() ?? statuses.at(-1)!),
      check: vi.fn(async () => snapshot({ state: 'available', version: '2.1.0', changelog: null })),
      install: vi.fn(async () => ({
        accepted: true as const,
        fromVersion: '2.0.0',
        targetVersion: '2.1.0',
        runtimeId: 'rt_1'
      })),
      ...over
    })
  }
  const run = (t: RemoteServerUpdateTransport, over?: Partial<RemoteServerUpdateEntry>) =>
    runRemoteServerUpdate(failed(over), t, noop, opts)
  const dl = (
    t: RemoteServerUpdateTransport,
    extra?: { from?: RemoteServerUpdaterSnapshot; checkedStatus?: RemoteServerUpdaterSnapshot }
  ) => downloadRemoteServerUpdate(failed(), t, noop, extra ? { ...opts, ...extra } : opts)
  const errOf = (res: RemoteServerUpdateEntry) => [res.phase, res.error]

  it('refuses stale Retry before check/download/install and reuses supplied `from`/`checkedStatus`', async () => {
    const { transport } = makeRun([snapshot({ state: 'idle' }, { runtimeId: 'rt_restarted' })])
    expect(errOf(await run(transport))).toEqual(['failed', 'remote_update_runtime_changed'])
    expect(transport.getUpdaterStatus).toHaveBeenCalledTimes(1)
    expect(transport.check).not.toHaveBeenCalled()
    expect(transport.download).not.toHaveBeenCalled()
    expect(transport.install).not.toHaveBeenCalled()

    const fromCase = makeRun([])
    const from = snapshot({ state: 'downloaded', version: '2.1.0' }, { runtimeId: 'rt_restarted' })
    expect(errOf(await dl(fromCase.transport, { from }))).toEqual([
      'failed',
      'remote_update_runtime_changed'
    ])
    expect(fromCase.transport.getUpdaterStatus).not.toHaveBeenCalled()

    const relayedOk = makeRun([snapshot({ state: 'downloaded', version: '2.1.0' })])
    const checkedStatus = snapshot({ state: 'available', version: '2.1.0', changelog: null })
    expect((await dl(relayedOk.transport, { checkedStatus })).phase).toBe('downloaded')
    expect(relayedOk.transport.check).toHaveBeenCalledTimes(1)
    expect(relayedOk.transport.getUpdaterStatus).toHaveBeenCalledTimes(1)
  })

  it('skips pre-check getUpdaterStatus when transport fences runtimeId, and handles matching/absent IDs', async () => {
    const fenced = makeRun([snapshot({ state: 'downloaded', version: '2.1.0' })], {
      fencesRuntimeId: true
    })
    expect((await run(fenced.transport)).phase).toBe('updated')
    expect(fenced.transport.getUpdaterStatus).toHaveBeenCalledTimes(1)

    const { transport } = makeRun([
      snapshot({ state: 'error', message: 'Transient download error' }),
      snapshot({ state: 'downloaded', version: '2.1.0' }),
      snapshot({ state: 'downloaded', version: '2.1.0' })
    ])
    expect(await run(transport)).toMatchObject({
      phase: 'updated',
      currentVersion: '2.1.0',
      runtimeId: 'rt_2'
    })

    const noExpected = makeRun([snapshot({ state: 'downloaded', version: '2.1.0' })])
    expect((await run(noExpected.transport, { runtimeId: null })).phase).toBe('updated')
    expect(noExpected.transport.getUpdaterStatus).toHaveBeenCalledTimes(1)

    const older = makeRun([
      snapshot({ state: 'idle' }, { runtimeId: '' }),
      snapshot({ state: 'downloaded', version: '2.1.0' }, { runtimeId: '' })
    ])
    expect((await dl(older.transport)).phase).toBe('downloaded')
  })

  it('aborts on mid-poll restart (check-poll and error snapshots) while preserving same-runtime errors', async () => {
    const checkPoll = makeRun(
      [snapshot({ state: 'idle' }), snapshot({ state: 'checking' }, { runtimeId: 'rt_restarted' })],
      { check: vi.fn(async () => snapshot({ state: 'checking' })) }
    )
    expect(errOf(await dl(checkPoll.transport))).toEqual([
      'failed',
      'remote_update_runtime_changed'
    ])
    expect(checkPoll.wait).not.toHaveBeenCalled()

    const restartedErr = makeRun([
      snapshot({ state: 'idle' }),
      snapshot({ state: 'error', message: 'Unrelated error on B' }, { runtimeId: 'rt_restarted' })
    ])
    expect(errOf(await dl(restartedErr.transport))).toEqual([
      'failed',
      'remote_update_runtime_changed'
    ])

    const sameErr = makeRun([
      snapshot({ state: 'idle' }),
      snapshot({ state: 'error', message: 'Checksum mismatch' })
    ])
    expect(errOf(await dl(sameErr.transport))).toEqual(['failed', 'Checksum mismatch'])
  })

  it('fences installRemoteServerUpdate before install, but skips fencing for an accepted restart wait', async () => {
    const stale = makeRun([snapshot({ state: 'idle' }, { runtimeId: 'rt_restarted' })])
    const st = await installRemoteServerUpdate(
      failed({ phase: 'downloaded' }),
      stale.transport,
      noop,
      opts
    )
    expect(errOf(st)).toEqual(['failed', 'remote_update_runtime_changed'])
    expect(stale.transport.install).not.toHaveBeenCalled()

    const accepted = makeRun([])
    const install = {
      accepted: true as const,
      fromVersion: '2.0.0',
      targetVersion: '2.1.0',
      runtimeId: 'rt_1'
    }
    const ac = await installRemoteServerUpdate(failed(), accepted.transport, noop, {
      ...opts,
      install
    })
    expect(ac.phase).toBe('updated')
    expect(accepted.transport.getUpdaterStatus).not.toHaveBeenCalled()
  })
})

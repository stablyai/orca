import { describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdaterSnapshot,
  type RemoteServerUpdateSupport
} from '../host-catalog/remote-server-update'
import type { PublicKnownRuntimeEnvironment } from '../host-catalog/runtime-environments'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type { UpdateStatus } from '../../updater/update-status-types'
import { updaterCodedMessage } from '../../updater/updater-failure-copy'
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

  it('surfaces releaseNotReady from host checks as failed rather than current', async () => {
    const releaseNotReady = snapshot({
      state: 'error',
      ...updaterCodedMessage('releaseNotReady'),
      retryable: true,
      userInitiated: true
    })
    const { transport } = createClockedTransport({
      check: vi.fn(async () => snapshot({ state: 'checking', userInitiated: true })),
      getUpdaterStatus: vi.fn(async () => releaseNotReady)
    })

    const inspected = await inspectRemoteServerUpdate(
      ENVIRONMENT,
      '2.1.0',
      transport,
      { targetTag: 'v2.1.0' },
      FULL_BUDGET
    )
    expect(inspected).toMatchObject({
      phase: 'failed',
      error: "A newer release isn't available for this device yet. Check again later."
    })

    const downloaded = await downloadRemoteServerUpdate(BASE_ENTRY, transport, noop, opts)
    expect(downloaded).toMatchObject({
      phase: 'failed',
      error: "A newer release isn't available for this device yet. Check again later."
    })
  })
})

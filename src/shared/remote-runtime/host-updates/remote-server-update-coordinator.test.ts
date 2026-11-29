import { describe, expect, it, vi } from 'vitest'
import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../host-catalog/remote-server-update'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../host-catalog/remote-server-update'
import type { PublicKnownRuntimeEnvironment } from '../host-catalog/runtime-environments'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type { UpdateCheckOptions, UpdateStatus } from '../../updater/update-status-types'
import {
  inspectRemoteServerUpdate,
  keepHostReport,
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateTransport
} from './remote-server-update-coordinator'
import { getRemoteServerParity } from './remote-server-version-skew'

const environment: PublicKnownRuntimeEnvironment = {
  id: 'env-1',
  name: 'Linux box',
  createdAt: 1,
  updatedAt: 1,
  pairingRevision: 1,
  lastUsedAt: null,
  runtimeId: 'runtime-1',
  endpoints: [{ id: 'access', kind: 'websocket', label: 'Access', endpoint: 'ws://fixture' }],
  preferredEndpointId: 'access'
}
const automatic: RemoteServerUpdateSupport = {
  installMode: 'interactive',
  automatic: true,
  reason: 'available'
}
const manual: RemoteServerUpdateSupport = {
  installMode: 'interactive',
  automatic: false,
  reason: 'manual-service-update-required'
}
const check: UpdateCheckOptions = { includePrerelease: false, includePerfPrerelease: false }
const timing = { operationTimeoutMs: 1_000, reconnectTimeoutMs: 1_000, pollIntervalMs: 1 }
const checking: UpdateStatus = { state: 'checking', userInitiated: true }
const delayedUpdate = {
  version: '1.4.281',
  releasedAt: '2026-11-25T00:00:00.000Z',
  availableAt: '2026-12-02T00:00:00.000Z',
  delayDays: 7
}

type FakeServer = {
  appVersion: string
  support?: RemoteServerUpdateSupport
  /** What `updater.check` answers at once; a check that ran answers "checking". */
  reply?: UpdateStatus
  /** Successive `updater.getStatus` answers; the last one repeats. */
  polls?: UpdateStatus[]
  runtimeId?: string
}

function fakeServer(server: FakeServer) {
  const support = server.support ?? automatic
  const runtimeId = server.runtimeId ?? 'runtime-1'
  let installed = false
  let pollIndex = 0
  const polls = server.polls ?? [{ state: 'idle' }]
  const snapshot = (status: UpdateStatus): RemoteServerUpdaterSnapshot => ({
    appVersion: server.appVersion,
    runtimeId,
    support,
    status
  })
  const calls = {
    check: vi.fn(async () => snapshot(server.reply ?? checking)),
    getUpdaterStatus: vi.fn(async () => {
      const status = polls[Math.min(pollIndex, polls.length - 1)]
      pollIndex += 1
      return snapshot(status)
    }),
    download: vi.fn(async () => snapshot({ state: 'downloading', percent: 0, version: '1.4.281' })),
    install: vi.fn(async (): Promise<RemoteServerUpdateInstallResult> => {
      installed = true
      return {
        accepted: true,
        fromVersion: server.appVersion,
        targetVersion: '1.4.281',
        runtimeId
      }
    })
  }
  const transport: RemoteServerUpdateTransport = {
    getRuntimeStatus: async (): Promise<RuntimeStatus> => ({
      runtimeId: installed ? 'runtime-2' : runtimeId,
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      appVersion: installed ? '1.4.281' : server.appVersion,
      capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY],
      remoteUpdateSupport: support
    }),
    getUpdaterStatus: calls.getUpdaterStatus,
    check: calls.check,
    download: calls.download,
    install: calls.install,
    wait: async () => {}
  }
  return { transport, calls }
}

describe('no remote row claims "up to date"', () => {
  it.each([
    ['equal', '1.4.280'],
    ['newer', '1.4.290']
  ])('an unchecked self-updating %s server states parity only', async (parity, version) => {
    const { transport, calls } = fakeServer({ appVersion: version })

    const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport)

    expect(entry.phase).toBe('unverified')
    expect(getRemoteServerParity(entry)).toBe(parity)
    expect(calls.check).not.toHaveBeenCalled()
  })

  it('keeps the Update action for an unchecked older self-updating server', async () => {
    const { transport } = fakeServer({ appVersion: '1.4.261' })

    const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport)

    expect(entry).toMatchObject({ phase: 'available', targetVersion: '1.4.280' })
  })

  it.each([
    ['same version', '1.4.280', 'unverified'],
    ['newer', '1.4.290', 'unverified'],
    ['older', '1.4.261', 'manual']
  ])('a %s server that cannot update itself is %s', async (_label, version, phase) => {
    const { transport } = fakeServer({ appVersion: version, support: manual })

    expect((await inspectRemoteServerUpdate(environment, '1.4.280', transport, check)).phase).toBe(
      phase
    )
  })

  it('treats the 0.0.0-dev placeholder as an unknown version, not an older one', async () => {
    const { transport } = fakeServer({ appVersion: '0.0.0-dev', support: manual })

    const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport)

    expect(getRemoteServerParity(entry)).toBe('unknown')
    expect(entry).toMatchObject({ phase: 'manual', targetVersion: null })
  })

  it('reports a quiet check at the same version as the server’s answer, not "up to date"', async () => {
    const { transport } = fakeServer({
      appVersion: '1.4.280',
      polls: [checking, { state: 'not-available' }]
    })

    const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport, check, timing)

    expect(entry).toMatchObject({ phase: 'unverified', hostReport: { kind: 'no-offer' } })
  })
})

describe('an explicit check', () => {
  it('offers exactly the version the server reported', async () => {
    const { transport } = fakeServer({
      appVersion: '1.4.261',
      polls: [{ state: 'available', version: '1.4.279', changelog: null }]
    })

    const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport, check, timing)

    expect(entry).toMatchObject({ phase: 'available', targetVersion: '1.4.279' })
  })

  it('keeps the release the server holds for its delay, with its reported date', async () => {
    const { transport } = fakeServer({
      appVersion: '1.4.280',
      polls: [{ state: 'not-available', delayedUpdate }]
    })

    const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport, check, timing)

    expect(entry.hostReport).toEqual({
      kind: 'held',
      version: '1.4.281',
      availableAt: '2026-12-02T00:00:00.000Z'
    })
  })

  it('stops polling on the first state that is not "checking"', async () => {
    const { transport, calls } = fakeServer({ appVersion: '1.4.261', polls: [{ state: 'idle' }] })

    const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport, check, timing)

    expect(calls.getUpdaterStatus).toHaveBeenCalledTimes(1)
    // Nothing was reported, so the row keeps its unchecked result and Update action.
    expect(entry).toMatchObject({ phase: 'available', targetVersion: '1.4.280', hostReport: null })
  })

  it.each([
    ['idle', { state: 'idle' } satisfies UpdateStatus],
    ['a standing "no update"', { state: 'not-available' } satisfies UpdateStatus]
  ])('reports nothing and never polls when the reply is %s', async (_label, reply) => {
    const { transport, calls } = fakeServer({ appVersion: '1.4.280', reply })

    const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport, check, timing)

    expect(entry).toMatchObject({ phase: 'unverified', hostReport: null })
    expect(calls.getUpdaterStatus).not.toHaveBeenCalled()
  })

  it('keeps a check error retryable', async () => {
    const { transport } = fakeServer({
      appVersion: '1.4.261',
      polls: [{ state: 'error', message: 'boom' }]
    })

    const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport, check, timing)

    expect(entry).toMatchObject({ phase: 'failed', error: 'boom' })
  })
})

describe('a refresh without a check', () => {
  const reported: RemoteServerUpdateEntry = {
    environmentId: 'env-1',
    name: 'Linux box',
    phase: 'unverified',
    currentVersion: '1.4.280',
    targetVersion: null,
    progress: null,
    runtimeId: 'runtime-1',
    liveTabCount: 0,
    liveLeafCount: 0,
    support: automatic,
    error: null,
    hostReport: { kind: 'held', version: '1.4.281', availableAt: '2026-12-02T00:00:00.000Z' }
  }

  it('keeps the last report while the same server process runs the same version', () => {
    expect(keepHostReport(reported, { ...reported, hostReport: null }).hostReport).toEqual(
      reported.hostReport
    )
  })

  it.each([
    ['a restarted server', { runtimeId: 'runtime-2' }],
    ['another version', { currentVersion: '1.4.281' }]
  ])('drops it for %s', (_label, change) => {
    expect(keepHostReport(reported, { ...reported, ...change, hostReport: null }).hostReport).toBe(
      null
    )
  })
})

describe('an update run', () => {
  const offered: RemoteServerUpdateEntry = {
    environmentId: 'env-1',
    name: 'Linux box',
    phase: 'available',
    currentVersion: '1.4.261',
    targetVersion: '1.4.281',
    progress: null,
    runtimeId: 'runtime-1',
    liveTabCount: 0,
    liveLeafCount: 0,
    support: automatic,
    error: null,
    clientVersion: '1.4.281'
  }

  it('refuses a server that restarted since its row was read, without checking it', async () => {
    const { transport, calls } = fakeServer({ appVersion: '1.4.261', runtimeId: 'runtime-9' })

    const result = await runRemoteServerUpdate(offered, transport, () => {}, { timing })

    expect(result).toMatchObject({ phase: 'failed', error: 'remote_update_runtime_changed' })
    expect(calls.check).not.toHaveBeenCalled()
  })

  it('follows a download of this target instead of checking over it, then installs it', async () => {
    const { transport, calls } = fakeServer({
      appVersion: '1.4.261',
      polls: [
        { state: 'downloading', percent: 40, version: '1.4.281' },
        { state: 'downloaded', version: '1.4.281' }
      ]
    })

    const result = await runRemoteServerUpdate(offered, transport, () => {}, { timing })

    expect(result.phase).toBe('updated')
    expect(calls.check).not.toHaveBeenCalled()
    expect(calls.download).not.toHaveBeenCalled()
    expect(calls.install).toHaveBeenCalledTimes(1)
  })

  it('reports another version already downloading without checking over it', async () => {
    const { transport, calls } = fakeServer({
      appVersion: '1.4.261',
      polls: [{ state: 'downloading', percent: 10, version: '1.4.282' }]
    })

    const result = await runRemoteServerUpdate(offered, transport, () => {}, { timing })

    expect(result).toMatchObject({ phase: 'failed', error: 'remote_update_busy' })
    expect(calls.check).not.toHaveBeenCalled()
    expect(calls.download).not.toHaveBeenCalled()
  })

  it('does not adopt a download of another version', async () => {
    const { transport, calls } = fakeServer({
      appVersion: '1.4.261',
      polls: [{ state: 'downloaded', version: '1.4.282' }]
    })

    const result = await runRemoteServerUpdate(offered, transport, () => {}, { timing })

    // It asks the server's updater instead, and never installs the other version.
    expect(calls.check).toHaveBeenCalledTimes(1)
    expect(calls.install).not.toHaveBeenCalled()
    expect(result).toMatchObject({ phase: 'failed', error: 'remote_update_not_available' })
  })

  it('settles at the target with the server’s answer, not "up to date"', async () => {
    const { transport } = fakeServer({
      appVersion: '1.4.281',
      polls: [{ state: 'idle' }, checking, { state: 'not-available' }]
    })

    const result = await runRemoteServerUpdate(offered, transport, () => {}, { timing })

    expect(result).toMatchObject({ phase: 'unverified', hostReport: { kind: 'no-offer' } })
  })

  it('ends a check the server did not run without polling out the budget', async () => {
    const { transport, calls } = fakeServer({ appVersion: '1.4.261', reply: { state: 'idle' } })

    const result = await runRemoteServerUpdate(offered, transport, () => {}, { timing })

    expect(result).toMatchObject({ phase: 'failed', error: 'remote_update_status_unavailable' })
    // Only the custody read before the check.
    expect(calls.getUpdaterStatus).toHaveBeenCalledTimes(1)
  })
})

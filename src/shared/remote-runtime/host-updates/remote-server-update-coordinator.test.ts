import { describe, expect, it, vi } from 'vitest'
import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../host-catalog/remote-server-update'
import type { PublicKnownRuntimeEnvironment } from '../host-catalog/runtime-environments'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type { UpdateCheckOptions, UpdateStatus } from '../../updater/update-status-types'
import {
  inspectRemoteServerUpdate,
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateTransport
} from './remote-server-update-coordinator'
import { getRemoteServerParity, withClientChannel } from './remote-server-update-report'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../host-catalog/remote-server-update'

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
const stableCheck: UpdateCheckOptions = { includePrerelease: false, includePerfPrerelease: false }
const perfCheck: UpdateCheckOptions = { includePrerelease: true, includePerfPrerelease: true }
const timing = { operationTimeoutMs: 1_000, reconnectTimeoutMs: 1_000, pollIntervalMs: 1 }
const delayedUpdate = {
  version: '1.4.281',
  releasedAt: '2026-11-25T00:00:00.000Z',
  availableAt: '2026-12-02T00:00:00.000Z',
  delayDays: 7
}
const checking: UpdateStatus = { state: 'checking', userInitiated: true }

type FakeServer = {
  appVersion: string
  support?: RemoteServerUpdateSupport | null
  capabilities?: string[]
  /** What `updater.check` answers at once; a check that ran answers "checking". */
  reply?: UpdateStatus
  /** Successive `updater.getStatus` answers; the last one repeats. */
  polls?: UpdateStatus[]
}

function fakeServer(server: FakeServer) {
  const support = server.support === undefined ? automatic : server.support
  let installed = false
  let pollIndex = 0
  const polls = server.polls ?? []
  const snapshot = (status: UpdateStatus): RemoteServerUpdaterSnapshot => ({
    appVersion: server.appVersion,
    runtimeId: 'runtime-1',
    support: support ?? manual,
    status
  })
  const runtimeStatus = (): RuntimeStatus => ({
    runtimeId: installed ? 'runtime-2' : 'runtime-1',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    appVersion: installed ? '1.4.281' : server.appVersion,
    capabilities: server.capabilities ?? [REMOTE_SERVER_UPDATE_CAPABILITY],
    ...(support ? { remoteUpdateSupport: support } : {})
  })
  const calls = {
    check: vi.fn(async () => snapshot(server.reply ?? checking)),
    getUpdaterStatus: vi.fn(async () => {
      const status = polls[Math.min(pollIndex, polls.length - 1)] ?? { state: 'idle' }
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
        runtimeId: 'runtime-1'
      }
    })
  }
  const transport: RemoteServerUpdateTransport = {
    getRuntimeStatus: async () => runtimeStatus(),
    getUpdaterStatus: calls.getUpdaterStatus,
    check: calls.check,
    download: calls.download,
    install: calls.install,
    wait: async () => {}
  }
  return { transport, calls }
}

function inspect(
  server: FakeServer,
  clientVersion: string,
  options?: UpdateCheckOptions
): Promise<RemoteServerUpdateEntry> {
  return inspectRemoteServerUpdate(
    environment,
    clientVersion,
    fakeServer(server).transport,
    options,
    timing
  )
}

describe('opening the list without a check states parity only', () => {
  it.each([
    ['equal', '1.4.280'],
    ['older', '1.4.261'],
    ['newer', '1.4.290']
  ])(
    'a self-updating %s server is neither up to date nor offered an update',
    async (parity, version) => {
      const { transport, calls } = fakeServer({ appVersion: version })

      const entry = await inspectRemoteServerUpdate(environment, '1.4.280', transport)

      expect(entry).toMatchObject({ phase: 'unverified', targetVersion: null, hostReport: null })
      expect(getRemoteServerParity(entry)).toBe(parity)
      expect(calls.check).not.toHaveBeenCalled()
      expect(calls.getUpdaterStatus).not.toHaveBeenCalled()
    }
  )

  it('needs a manual update to this app version when a server that cannot update itself is older', async () => {
    const entry = await inspect({ appVersion: '1.4.261', support: manual }, '1.4.280', stableCheck)
    expect(entry).toMatchObject({ phase: 'manual', targetVersion: '1.4.280' })
  })

  it.each([
    ['same version', '1.4.280'],
    ['newer', '1.4.290']
  ])('only states parity for a %s server that cannot update itself', async (_label, version) => {
    const entry = await inspect({ appVersion: version, support: manual }, '1.4.280', stableCheck)
    expect(entry).toMatchObject({ phase: 'unverified', targetVersion: null })
  })

  it('treats a server without the update capability as manual', async () => {
    const entry = await inspect(
      { appVersion: '1.4.261', support: null, capabilities: [] },
      '1.4.280',
      stableCheck
    )
    expect(entry.phase).toBe('manual')
  })

  it('treats the 0.0.0-dev placeholder as an unknown version, not an older one', async () => {
    const entry = await inspect({ appVersion: '0.0.0-dev', support: manual }, '1.4.280')
    expect(getRemoteServerParity(entry)).toBe('unknown')
    expect(entry).toMatchObject({ phase: 'manual', targetVersion: null })
  })
})

describe('a check from this request', () => {
  it('offers exactly the version the server reported', async () => {
    const entry = await inspect(
      {
        appVersion: '1.4.261',
        polls: [checking, { state: 'available', version: '1.4.279', changelog: null }]
      },
      '1.4.280',
      stableCheck
    )
    expect(entry).toMatchObject({ phase: 'available', targetVersion: '1.4.279' })
  })

  it('is up to date only at this app version, on a channel covering it', async () => {
    const entry = await inspect(
      { appVersion: '1.4.280', polls: [{ state: 'not-available' }] },
      '1.4.280',
      stableCheck
    )
    expect(entry).toMatchObject({
      phase: 'current',
      hostReport: { kind: 'none', channel: 'stable', coversClient: true }
    })
  })

  it('keeps the release a server holds for its delay, even at this app version', async () => {
    const entry = await inspect(
      { appVersion: '1.4.280', polls: [{ state: 'not-available', delayedUpdate }] },
      '1.4.280',
      stableCheck
    )
    expect(entry).toMatchObject({
      phase: 'unverified',
      hostReport: { kind: 'held', version: '1.4.281', availableAt: '2026-12-02T00:00:00.000Z' }
    })
  })

  it('keeps the held release when this app is on a channel the check did not cover', async () => {
    const entry = await inspect(
      { appVersion: '1.4.280', polls: [{ state: 'not-available', delayedUpdate }] },
      '1.4.281-rc.1',
      stableCheck
    )
    expect(entry.hostReport).toMatchObject({ kind: 'held', version: '1.4.281' })
  })

  it('does not call a stable app up to date after a perf-only check', async () => {
    const entry = await inspect(
      { appVersion: '1.4.280', polls: [{ state: 'not-available' }] },
      '1.4.280',
      perfCheck
    )
    expect(entry).toMatchObject({
      phase: 'unverified',
      hostReport: { kind: 'none', channel: 'perf', coversClient: false }
    })
  })

  it.each([
    ['older', '1.4.261', true],
    ['newer', '1.4.290', true]
  ])(
    'reports a quiet check on an %s server without calling it up to date',
    async (_label, version, covers) => {
      const entry = await inspect(
        { appVersion: version, polls: [{ state: 'not-available' }] },
        '1.4.280',
        stableCheck
      )
      expect(entry).toMatchObject({
        phase: 'unverified',
        hostReport: { kind: 'none', channel: 'stable', coversClient: covers }
      })
    }
  )

  it('reports a release this server’s macOS is too old for', async () => {
    const entry = await inspect(
      {
        appVersion: '1.4.280',
        polls: [
          {
            state: 'not-available',
            unsupportedSystemUpdate: { version: '1.4.281', minimumMacosVersion: '13' }
          }
        ]
      },
      '1.4.280',
      stableCheck
    )
    expect(entry.hostReport).toEqual({
      kind: 'unsupported-system',
      version: '1.4.281',
      minimumMacosVersion: '13'
    })
  })

  it.each([
    [
      'with its code',
      {
        state: 'error',
        message: 'Your team manages Orca updates.',
        messageCode: 'teamUpdatePolicy'
      } satisfies UpdateStatus
    ],
    [
      'from an older server without the code',
      { state: 'error', message: 'Your team manages Orca updates.' } satisfies UpdateStatus
    ]
  ])('reports a team-policy refusal %s, with no retry', async (_label, reply) => {
    const entry = await inspect({ appVersion: '1.4.261', reply }, '1.4.280', perfCheck)
    expect(entry).toMatchObject({
      phase: 'unverified',
      error: null,
      hostReport: { kind: 'refused', message: 'Your team manages Orca updates.' }
    })
  })

  it('keeps other check errors retryable', async () => {
    const entry = await inspect(
      { appVersion: '1.4.261', polls: [{ state: 'error', message: 'boom' }] },
      '1.4.280',
      stableCheck
    )
    expect(entry).toMatchObject({ phase: 'failed', error: 'boom' })
  })

  it.each([
    ['idle', { state: 'idle' } satisfies UpdateStatus],
    [
      'a stale offer',
      { state: 'available', version: '1.4.279', changelog: null } satisfies UpdateStatus
    ]
  ])(
    'reports a reply of %s as a check that did not run, without polling',
    async (_label, reply) => {
      const { transport, calls } = fakeServer({ appVersion: '1.4.261', reply })

      const entry = await inspectRemoteServerUpdate(
        environment,
        '1.4.280',
        transport,
        stableCheck,
        timing
      )

      expect(entry).toMatchObject({ phase: 'unverified', hostReport: { kind: 'not-run' } })
      expect(calls.getUpdaterStatus).not.toHaveBeenCalled()
    }
  )

  it('offers to install a download held for a team restart, without polling to a timeout', async () => {
    const reply: UpdateStatus = {
      state: 'downloaded',
      version: '1.4.281',
      teamRestart: { phase: 'ready', deadlineAt: 1 }
    }
    const { transport, calls } = fakeServer({ appVersion: '1.4.280', reply })

    const entry = await inspectRemoteServerUpdate(
      environment,
      '1.4.280',
      transport,
      stableCheck,
      timing
    )

    expect(entry).toMatchObject({
      phase: 'available',
      targetVersion: '1.4.281',
      hostReport: { kind: 'offer', state: 'downloaded', version: '1.4.281' }
    })
    expect(calls.getUpdaterStatus).not.toHaveBeenCalled()
  })

  it('settles on a team-required offer that went straight to downloading', async () => {
    const entry = await inspect(
      {
        appVersion: '1.4.280',
        polls: [checking, { state: 'downloading', percent: 12, version: '1.4.281' }]
      },
      '1.4.280',
      stableCheck
    )
    expect(entry).toMatchObject({
      phase: 'available',
      hostReport: { kind: 'offer', state: 'downloading', version: '1.4.281', percent: 12 }
    })
  })

  it('offers nothing while the server is already installing', async () => {
    const entry = await inspect(
      {
        appVersion: '1.4.280',
        reply: { state: 'downloaded', version: '1.4.281', installing: true }
      },
      '1.4.280',
      stableCheck
    )
    expect(entry).toMatchObject({
      phase: 'unverified',
      hostReport: { kind: 'offer', installing: true }
    })
  })
})

describe("the app's own channel is always part of a check", () => {
  it.each([
    ['a stable app', '1.4.280', { includePrerelease: false, includePerfPrerelease: false }],
    ['an RC app', '1.4.281-rc.1', { includePrerelease: true, includePerfPrerelease: false }],
    ['a perf app', '1.4.281-rc.1.perf', { includePrerelease: true, includePerfPrerelease: true }]
  ])('adds it for %s on a plain click', (_label, clientVersion, expected) => {
    expect(
      withClientChannel({ includePrerelease: false, includePerfPrerelease: false }, clientVersion)
    ).toEqual(expected)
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

  it('settles on what the server reported, with its hold, instead of a failure to retry', async () => {
    const { transport, calls } = fakeServer({
      appVersion: '1.4.261',
      polls: [{ state: 'not-available', delayedUpdate }]
    })

    const result = await runRemoteServerUpdate(offered, transport, () => {}, { timing })

    expect(result).toMatchObject({
      phase: 'unverified',
      error: null,
      hostReport: { kind: 'held', version: '1.4.281', availableAt: '2026-12-02T00:00:00.000Z' }
    })
    expect(calls.download).not.toHaveBeenCalled()
  })

  it('installs a download the server already holds, without downloading again', async () => {
    const { transport, calls } = fakeServer({
      appVersion: '1.4.261',
      reply: {
        state: 'downloaded',
        version: '1.4.281',
        teamRestart: { phase: 'ready', deadlineAt: 1 }
      }
    })

    const result = await runRemoteServerUpdate(offered, transport, () => {}, { timing })

    expect(result).toMatchObject({ phase: 'updated', currentVersion: '1.4.281' })
    expect(calls.download).not.toHaveBeenCalled()
    expect(calls.install).toHaveBeenCalledTimes(1)
  })

  it('follows a download the server started itself, then installs it', async () => {
    const { transport, calls } = fakeServer({
      appVersion: '1.4.261',
      polls: [
        checking,
        { state: 'downloading', percent: 40, version: '1.4.281' },
        { state: 'downloaded', version: '1.4.281' }
      ]
    })

    const result = await runRemoteServerUpdate(offered, transport, () => {}, { timing })

    expect(result.phase).toBe('updated')
    expect(calls.download).not.toHaveBeenCalled()
    expect(calls.install).toHaveBeenCalledTimes(1)
  })
})

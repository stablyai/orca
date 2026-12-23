import { describe, expect, it, vi } from 'vitest'
import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot
} from '../host-catalog/remote-server-update'
import { readRemoteServerInstallFailure } from './remote-server-install-failure-probe'
import { waitForReplacementRuntime } from './remote-server-restart-wait'
import { RemoteServerUpdaterStatusError } from './remote-server-updater-polling'

const INSTALL: RemoteServerUpdateInstallResult = {
  accepted: true,
  fromVersion: '2.0.0',
  targetVersion: '2.1.0',
  runtimeId: 'rt_before'
}

const SUPPORT = {
  installMode: 'supervised-headless-serve' as const,
  automatic: true,
  reason: 'available' as const
}

describe('readRemoteServerInstallFailure', () => {
  it('surfaces an install failure on the original runtimeId', async () => {
    const status = {
      state: 'error' as const,
      message: 'Failed to start installer',
      failurePhase: 'install' as const
    }
    const result = await readRemoteServerInstallFailure(
      'env_1',
      {
        getUpdaterStatus: async (): Promise<RemoteServerUpdaterSnapshot> => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_before',
          support: SUPPORT,
          status
        })
      },
      INSTALL,
      { runtimeId: 'rt_before' }
    )
    expect(result).toEqual(status)
  })

  it('surfaces a post-rollback install error across a restarted runtimeId for the matching targetVersion', async () => {
    const status = {
      state: 'error' as const,
      message: 'Candidate failed health check; rolled back to 2.0.0',
      failurePhase: 'install' as const,
      version: '2.1.0'
    }
    const result = await readRemoteServerInstallFailure(
      'env_1',
      {
        getUpdaterStatus: async (): Promise<RemoteServerUpdaterSnapshot> => ({
          appVersion: '2.0.0',
          runtimeId: 'rt_rolled_back',
          support: SUPPORT,
          status
        })
      },
      INSTALL,
      { runtimeId: 'rt_rolled_back' }
    )
    expect(result).toEqual(status)
  })

  it('ignores non-install or mismatched-version errors on a restarted runtimeId', async () => {
    const transport = (
      status: RemoteServerUpdaterSnapshot['status'],
      runtimeId = 'rt_rolled_back'
    ) => ({
      getUpdaterStatus: async (): Promise<RemoteServerUpdaterSnapshot> => ({
        appVersion: '2.0.0',
        runtimeId,
        support: SUPPORT,
        status
      })
    })

    // Wrong failurePhase.
    await expect(
      readRemoteServerInstallFailure(
        'env_1',
        transport({
          state: 'error',
          message: 'Download error',
          failurePhase: 'download',
          version: '2.1.0'
        }),
        INSTALL,
        { runtimeId: 'rt_rolled_back' }
      )
    ).resolves.toBeNull()

    // Different target version.
    await expect(
      readRemoteServerInstallFailure(
        'env_1',
        transport({
          state: 'error',
          message: 'Older rollback',
          failurePhase: 'install',
          version: '2.0.9'
        }),
        INSTALL,
        { runtimeId: 'rt_rolled_back' }
      )
    ).resolves.toBeNull()

    // Missing failurePhase/version.
    await expect(
      readRemoteServerInstallFailure(
        'env_1',
        transport({ state: 'error', message: 'Generic error' }),
        INSTALL,
        { runtimeId: 'rt_rolled_back' }
      )
    ).resolves.toBeNull()

    // Snapshot runtimeId disagrees with observed status runtimeId.
    await expect(
      readRemoteServerInstallFailure(
        'env_1',
        transport(
          {
            state: 'error',
            message: 'Stale error',
            failurePhase: 'install',
            version: '2.1.0'
          },
          'rt_other'
        ),
        INSTALL,
        { runtimeId: 'rt_rolled_back' }
      )
    ).resolves.toBeNull()
  })

  it('waitForReplacementRuntime surfaces a post-rollback error immediately instead of timing out', async () => {
    let clock = 0
    const rollbackStatus = {
      state: 'error' as const,
      message: 'Candidate failed health check; rolled back to 2.0.0',
      failurePhase: 'install' as const,
      version: '2.1.0'
    }
    const getRuntimeStatus = vi
      .fn()
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValue({
        runtimeId: 'rt_rolled_back',
        appVersion: '2.0.0'
      })
    const wait = vi.fn(async (ms: number) => {
      clock += ms
    })

    await expect(
      waitForReplacementRuntime(
        'env_1',
        {
          getRuntimeStatus,
          getUpdaterStatus: async () => ({
            appVersion: '2.0.0',
            runtimeId: 'rt_rolled_back',
            support: SUPPORT,
            status: rollbackStatus
          }),
          wait,
          now: () => clock
        },
        INSTALL,
        { reconnectTimeoutMs: 180_000, pollIntervalMs: 500 }
      )
    ).rejects.toThrow(RemoteServerUpdaterStatusError)

    expect(clock).toBeLessThan(2_000)
  })
})

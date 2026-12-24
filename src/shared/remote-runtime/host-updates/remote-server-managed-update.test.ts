import { expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../host-catalog/runtime-environments'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type { RemoteServerUpdateTransport } from './remote-server-update-entry'
import {
  inspectRemoteServerUpdate,
  runRemoteServerUpdate
} from './remote-server-update-coordinator'

const unused = () => Promise.reject(new Error('Not used by a server managed over SSH'))

const HOST: PublicKnownRuntimeEnvironment = {
  id: 'host',
  name: 'host',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: 'ssh',
  orcadDeployment: { sshTargetId: 'ssh-1', sshTargetGeneration: 1, localPort: 1, remotePort: 2 }
}

const STATUS: RuntimeStatus = {
  runtimeId: 'runtime-1',
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  appVersion: '1.4.300'
}

/** A server whose first SSH check fails; `availableUpdate` is what the host offers once it answers. */
async function runAfterFailedCheck(availableUpdate: string | null) {
  const updateManaged = vi.fn(async () => ({
    outcome: 'updated' as const,
    environment: HOST,
    activeVersion: 'build-b'
  }))
  const transport: RemoteServerUpdateTransport = {
    getRuntimeStatus: async () => STATUS,
    getManagedStatus: vi.fn().mockRejectedValueOnce(new Error('ssh reset')).mockResolvedValue({
      activeVersion: 'build-a',
      recovery: null,
      migration: null,
      deferredUpdate: null,
      availableUpdate
    }),
    updateManaged,
    getUpdaterStatus: unused,
    check: unused,
    download: unused,
    install: unused,
    wait: async () => {}
  }
  const checked = await inspectRemoteServerUpdate(HOST, '1.4.313', transport)
  expect(checked.phase).toBe('failed')
  return { result: await runRemoteServerUpdate(checked, transport, () => {}), updateManaged }
}

// The host offers nothing for a build the user rolled back from, and an update request overrides that.
it('updates after a failed check only if the server then offers the update', async () => {
  const rolledBack = await runAfterFailedCheck(null)
  expect(rolledBack.updateManaged).not.toHaveBeenCalled()
  expect(rolledBack.result).toMatchObject({ phase: 'manual', error: null })

  const behind = await runAfterFailedCheck('build-b')
  expect(behind.updateManaged).toHaveBeenCalledOnce()
  expect(behind.result.phase).toBe('updated')
})

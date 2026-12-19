import { afterEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import { RemoteRuntimeClientError } from '../../remote-runtime/remote-runtime-client-error'
import { RuntimeEnvironmentStoreError } from '../../remote-runtime/host-store/runtime-environment-store-records'
import { browserCreateFailureCode } from '../../../renderer/src/runtime/browser/creation/web-runtime-browser-create-failure-code'
import { toBrowserClientHostPrepareIpcError } from './browser-client-host-prepare-error-code'

/** Simulates Electron ipcMain.handle -> ipcRenderer.invoke stripping .code and prefixing the message. */
function throughElectronIpcAndRendererWrap(mainError: unknown): Error {
  const ipcError = toBrowserClientHostPrepareIpcError(mainError)
  const rendererIpcError = new Error(
    `Error invoking remote method 'runtimeEnvironments:prepareBrowserClientHostPlacement': Error: ${ipcError.message}`
  )
  return new Error(
    "Couldn't start the remote browser on this desktop. Check the paired connection and try again.",
    { cause: rendererIpcError }
  )
}

describe('browser client host prepare error code propagation', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    [
      'identity conflict flattened under runtime_error',
      new RemoteRuntimeClientError('runtime_error', 'browser_host_identity_conflict'),
      'browser_host_identity_conflict'
    ],
    [
      'pairing revision drift',
      new Error('browser_client_host_pairing_changed'),
      'browser_client_host_pairing_changed'
    ],
    [
      'runtime graph not ready',
      new Error('browser_client_host_runtime_not_ready'),
      'browser_client_host_runtime_not_ready'
    ],
    [
      'runtime identity changed',
      new Error('browser_client_host_runtime_identity_changed'),
      'browser_client_host_runtime_identity_changed'
    ],
    [
      'manually disconnected environment',
      new Error('runtime_manually_disconnected'),
      'runtime_manually_disconnected'
    ],
    [
      'attach timeout with prose message',
      new RemoteRuntimeClientError('runtime_timeout', 'Browser host lease attach timed out.'),
      'runtime_timeout'
    ],
    [
      'transport closed with prose message',
      new RemoteRuntimeClientError(
        'remote_runtime_unavailable',
        'Remote runtime browser host lease transport closed.'
      ),
      'remote_runtime_unavailable'
    ],
    [
      'store lookup missing environment',
      new RuntimeEnvironmentStoreError('invalid_argument', 'Unknown environment: shared-agent-x'),
      'invalid_argument'
    ],
    [
      'device capacity refusal',
      new RemoteRuntimeClientError('runtime_error', 'browser_host_device_capacity'),
      'browser_host_device_capacity'
    ],
    [
      'teammate view gone',
      new RemoteRuntimeClientError('runtime_error', 'unknown_tab_list_person'),
      'unknown_tab_list_person'
    ],
    ['request schema error', new ZodError([]), 'invalid_params']
  ])('preserves allowlisted code across IPC for %s', (_label, error, expectedCode) => {
    const wrapped = throughElectronIpcAndRendererWrap(error)
    expect(browserCreateFailureCode(wrapped)).toBe(expectedCode)
  })

  it('recognizes explicit client placement unavailable errors thrown in renderer', () => {
    expect(browserCreateFailureCode(new Error('browser_client_host_unavailable'))).toBe(
      'browser_client_host_unavailable'
    )
  })

  it('strips arbitrary error text, URLs, and unknown host codes before crossing IPC', () => {
    const withUrl = new Error('Failed preparing https://private.example/reset?token=secret123')
    const ipcForUrl = toBrowserClientHostPrepareIpcError(withUrl)
    expect(ipcForUrl.message).not.toContain('private.example')
    expect(ipcForUrl.message).not.toContain('secret123')
    expect(browserCreateFailureCode(throughElectronIpcAndRendererWrap(withUrl))).toBeNull()

    const withUnknownCode = Object.assign(new Error('secret prose'), {
      code: 'custom_unlisted_token_999'
    })
    const ipcForUnknown = toBrowserClientHostPrepareIpcError(withUnknownCode)
    expect(ipcForUnknown.message).not.toContain('custom_unlisted_token_999')
    expect(ipcForUnknown.message).not.toContain('secret prose')
    expect(browserCreateFailureCode(throughElectronIpcAndRendererWrap(withUnknownCode))).toBeNull()
  })
})

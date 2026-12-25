// A pane on another computer's WSL host, through main's real idle gate: only the user starts a host
// Orca stopped idle, and a Reconnect the host refuses says why instead of retrying.
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../src/shared/remote-runtime/remote-runtime-pty-id'
import {
  createRemoteRuntimeTransportMocks,
  readyHostSessionInventoryResponse
} from '../../../src/renderer/src/components/terminal-pane/pty-transport/remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../../../src/renderer/src/components/terminal-pane/pty-transport/remote/remote-runtime-pty-transport-stream-fixtures'
import type { PtyTransportRecoveryState } from '../../../src/renderer/src/components/terminal-pane/pty-transport/pty-transport-types'

type Machine = {
  host: 'running' | 'idle' | 'stopped'
  snapshot: object
  requests: { idlePassive: boolean; personAsked: boolean }[]
}
const machine = vi.hoisted((): Machine => ({ host: 'running', snapshot: {}, requests: [] }))
const answerAsHost = vi.hoisted(
  (): { call: ((request: { method: string; params: unknown }) => unknown) | null } => ({
    call: null
  })
)

vi.mock('../../../src/renderer/src/store/index', () => ({
  useAppStore: { getState: () => ({ tabsByWorktree: {} }) }
}))
vi.mock(
  '../../../src/main/ipc/runtime-environments/connections/runtime-environment-request-connections',
  () => ({
    getRuntimeEnvironmentStatusSnapshot: () => machine.snapshot
  })
)
vi.mock(
  '../../../src/main/ipc/runtime-environments/connections/runtime-environment-relay-link',
  () => ({ clearRelayDialHolds: () => {} })
)
vi.mock(
  '../../../src/main/ipc/runtime-environments/connectivity/runtime-environment-manual-disconnect',
  () => ({ isRuntimeEnvironmentManuallyDisconnected: () => false })
)
vi.mock(
  '../../../src/shared/remote-runtime/host-store/runtime-environment-store',
  async (actual) => ({
    ...(await actual<object>()),
    resolveEnvironment: async (_path: string, id: string) => ({
      id,
      name: 'winpc',
      pairingRevision: 7
    })
  })
)
vi.mock('../../../src/shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({})
}))
vi.mock(
  '../../../src/main/ipc/runtime-environments/relayed-wsl/relayed-wsl-host-connection',
  () => ({
    relayedWslHostConnection: () => ({
      request: async (
        method: string,
        params: unknown,
        _timeoutMs: number,
        envelope: { personAsked?: boolean },
        _signal: unknown,
        { idlePassive }: { idlePassive: boolean }
      ) => {
        machine.requests.push({ idlePassive, personAsked: envelope.personAsked === true })
        if (machine.host === 'idle' && !idlePassive) {
          machine.host = 'running'
        }
        return machine.host === 'running'
          ? answerAsHost.call!({ method, params })
          : { ok: false, error: { code: 'remote_runtime_unavailable', message: 'unavailable' } }
      }
    })
  })
)

const connected = {
  verification: 'verified',
  status: { capabilities: ['runtime.client-relay.v1'] }
}
const wsl = 'relayed-wsl:server:wsl%3AUbuntu'
let callbacks: MultiplexSubscriptionCallbacks = null
const bridge = createRemoteRuntimeTransportMocks({
  getCallbacks: () => callbacks,
  setCallbacks: (next) => {
    callbacks = next
  },
  getResolvedPaneHandle: () => 'terminal-1',
  setResolvedPaneHandle: () => {}
})

beforeEach(async () => {
  bridge.resetRemoteRuntimeTransport()
  machine.host = 'running'
  machine.snapshot = connected
  machine.requests = []
  const answer = bridge.runtimeCall.getMockImplementation()!
  answerAsHost.call = (request) =>
    request.method === 'session.tabs.list'
      ? readyHostSessionInventoryResponse('terminal-1')
      : answer(request)
  const { relayedWslHostCall } =
    await import('../../../src/main/ipc/runtime-environments/relayed-wsl/relayed-wsl-host-calls')
  bridge.runtimeCall.mockImplementation((call) => relayedWslHostCall('', call))
})
afterEach(() => vi.unstubAllGlobals())

async function paneConnects(streams: number): Promise<void> {
  await vi.waitFor(() => expect(bridge.subscribeFrameCount()).toBe(streams), 5_000)
  const { streamId } = bridge.latestSubscribePayload()
  callbacks?.onResponse({ ok: true, result: { type: 'subscribed', streamId, capabilities: {} } })
  bridge.emitSnapshot(streamId, 'prompt$ ')
}

async function listHost(host: 'idle' | 'stopped'): Promise<void> {
  const { noteRelayedWslHostsListed } =
    await import('../../../src/main/ipc/runtime-environments/relayed-wsl/relayed-wsl-host-idle-marks')
  noteRelayedWslHostsListed('server', [
    {
      environmentId: wsl,
      pairedEnvironmentId: 'server',
      pairedName: 'winpc',
      label: 'Ubuntu',
      distro: 'Ubuntu',
      relay: 'unavailable',
      ...(host === 'idle' ? { idle: true } : {})
    }
  ])
}

/** The host goes down and the pane's stream with it; its own retries run and are refused. */
async function hostGoesDown(host: 'idle' | 'stopped'): Promise<void> {
  await listHost(host)
  machine.host = host
  machine.requests = []
  callbacks?.onClose?.()
  await vi.waitFor(() => expect(machine.requests.length).toBeGreaterThan(2), 5_000)
  expect(machine.requests.filter(({ idlePassive }) => !idlePassive)).toEqual([])
  expect(machine.host).toBe(host)
}

async function createPane() {
  const { replaceRuntimeEnvironmentRevisions } =
    await import('../../../src/renderer/src/runtime/rpc/environment-revisions/runtime-environment-revision')
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1, pairingRevision: 7 }])
  const { createRemoteRuntimePtyTransport } =
    await import('../../../src/renderer/src/components/terminal-pane/pty-transport/remote-runtime/remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport(wsl, {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1'
  })
  onTestFinished(() => transport.destroy?.())
  return transport
}

function attachPane(
  transport: Awaited<ReturnType<typeof createPane>>,
  onRecoveryStateChange?: (state: PtyTransportRecoveryState) => void
): void {
  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', wsl),
    callbacks: { onRecoveryStateChange }
  })
}

async function openPane(onRecoveryStateChange?: (state: PtyTransportRecoveryState) => void) {
  const transport = await createPane()
  attachPane(transport, onRecoveryStateChange)
  await paneConnects(1)
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
  // What the pane's Reconnect button does.
  const reconnect = (): void => {
    transport.wakeForUse?.(true)
    transport.retryRecovery?.(true)
  }
  return { transport, reconnect }
}

it.each(['Reconnect', 'reveal', 'key'] as const)(
  'starts an idle-stopped host for the user (%s), never for the retries before or after',
  async (act) => {
    const { transport, reconnect } = await openPane()
    await hostGoesDown('idle')
    if (act === 'Reconnect') {
      reconnect()
    } else if (act === 'reveal') {
      transport.wakeForUse?.()
    } else {
      transport.sendInput('a', 'driving')
    }
    await vi.waitFor(() => expect(machine.host).toBe('running'), 5_000)
    await paneConnects(2)
    await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
    await hostGoesDown('idle')
  }
)

it('asks once for a host that is down, then stops retrying and says why', async () => {
  const states: PtyTransportRecoveryState[] = []
  const { reconnect } = await openPane((state) => states.push(state))
  await hostGoesDown('stopped')
  machine.requests = []
  reconnect()
  await vi.waitFor(() => expect(states.at(-1)?.phase).toBe('disconnected'), 5_000)
  expect(states.at(-1)?.failure).toContain('winpc can’t reach this WSL host right now.')
  expect(machine.requests.filter(({ personAsked }) => personAsked)).toHaveLength(1)
})

it("does not start the host for the pane's own second open", async () => {
  const { transport } = await openPane()
  await hostGoesDown('idle')
  machine.requests = []
  void transport.connect({ url: '', callbacks: {} })
  await vi.waitFor(() => expect(machine.requests.length).toBeGreaterThan(2), 5_000)
  expect(machine.host).toBe('idle')
})

it('stops retrying and says how to pair again once the computer revoked access', async () => {
  const states: PtyTransportRecoveryState[] = []
  await openPane((state) => states.push(state))
  bridge.runtimeCall.mockClear()
  // Only its link dropped so far: an offline computer keeps the pane retrying.
  machine.snapshot = { verification: 'unavailable' }
  callbacks?.onClose?.()
  await vi.waitFor(() => expect(bridge.runtimeCall.mock.calls.length).toBeGreaterThan(2), 5_000)
  expect(states.at(-1)?.phase).toBe('recovering')
  // Back, but its WSL host refuses it until it repairs that pairing: temporary too.
  machine.requests = []
  answerAsHost.call = () => ({ ok: false, error: { code: 'unauthorized', message: 'Invalid' } })
  machine.snapshot = connected
  await vi.waitFor(() => expect(machine.requests.length).toBeGreaterThan(2), 5_000)
  expect(states.at(-1)?.phase).toBe('recovering')

  machine.snapshot = { verification: 'blocked', blockedReason: 'access-revoked' }
  await vi.waitFor(() => expect(states.at(-1)?.phase).toBe('disconnected'), 5_000)
  expect(states.at(-1)?.failure).toBe(
    'This server revoked access for this computer. Re-pair with a new pairing link from the server to reconnect.'
  )
})

it('reopens a pane first opened while access was revoked, without starting its host', async () => {
  const states: PtyTransportRecoveryState[] = []
  machine.snapshot = { verification: 'blocked', blockedReason: 'access-revoked' }
  const transport = await createPane()
  attachPane(transport, (state) => states.push(state))
  await vi.waitFor(() => expect(states.at(-1)?.phase).toBe('disconnected'), 5_000)
  expect(states.at(-1)?.failure).toContain('This server revoked access for this computer.')

  machine.snapshot = connected
  await listHost('idle')
  machine.host = 'idle'
  // What the pane's own return does once the computer accepts this client again.
  expect(transport.retryRecovery?.()).toBe(true)
  await vi.waitFor(() => expect(machine.requests.length).toBeGreaterThan(2), 5_000)
  expect(machine.host).toBe('idle')

  machine.host = 'running'
  await paneConnects(1)
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
})

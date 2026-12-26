// A Mac paired with a Windows desktop and, directly, with that desktop's own WSL host saw the host
// twice: once direct and once relayed by the desktop. The relayed copy folds into the direct
// pairing's row by store and process identity (never by name), and its id still resolves to that
// row, so anything opened through the relay keeps routing there.
import { afterEach, describe, expect, it } from 'vitest'
import { runtimeEnvironmentStatusFromSnapshot } from '../host-status/runtime-host-status'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import { relayedWslDirectCopies } from './relayed-wsl-direct-copies'
import { toRelayedWslHostEnvironmentId } from './relayed-wsl-host-id'
import { setRelayedWslHosts } from './relayed-wsl-hosts'
import type { RelayedWslHostView } from './relayed-wsl-host-view'

const WINDOWS = 'env-windows'
const DIRECT = 'env-wsl-direct'
const INSTALLATION = '11111111-2222-4333-8444-555555555555'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: WINDOWS,
  hostEnvironmentId: 'wsl:Ubuntu'
})

const view = (overrides: Partial<RelayedWslHostView> = {}): RelayedWslHostView => ({
  environmentId: RELAYED,
  pairedEnvironmentId: WINDOWS,
  pairedName: 'Windows PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready',
  installationId: INSTALLATION,
  runtimeId: 'rt-wsl',
  ...overrides
})

function verified(
  environmentId: string,
  installationId: string,
  runtimeId: string,
  verification: 'verified' | 'blocked' = 'verified',
  transport: 'ready' | 'disconnected' = 'ready'
) {
  return runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the match reads only these fields.
    status: {
      runtimeId,
      capabilities: [],
      hostDescriptor: { installationId }
    } as unknown as RuntimeStatus,
    verification,
    transport
  })
}

const environments = [
  { id: WINDOWS, name: 'Windows PC' },
  { id: DIRECT, name: 'Ubuntu (direct)' }
]
const statuses = (direct = verified(DIRECT, INSTALLATION, 'rt-wsl')) =>
  new Map([
    [WINDOWS, verified(WINDOWS, '99999999-2222-4333-8444-555555555555', 'rt-win')],
    [DIRECT, direct]
  ])

afterEach(() => setRelayedWslHosts([]))

describe('relayedWslDirectCopies', () => {
  it('matches a relayed host to the direct pairing of the same store and process', () => {
    expect(relayedWslDirectCopies([view()], environments, statuses())).toEqual(
      new Map([[RELAYED, DIRECT]])
    )
  })

  it('keeps two copies of one store apart when they name different processes', () => {
    const other = view({ runtimeId: 'rt-copy' })
    expect(relayedWslDirectCopies([other], environments, statuses()).size).toBe(0)
  })

  it('never matches on a name, nor without the store identity', () => {
    const named = view({ installationId: undefined, label: 'Ubuntu (direct)' })
    expect(relayedWslDirectCopies([named], environments, statuses()).size).toBe(0)
  })

  it('folds neither of two relayed hosts that match one direct pairing (a cloned distro)', () => {
    const clone = view({
      environmentId: toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: WINDOWS,
        hostEnvironmentId: 'wsl:Ubuntu-clone'
      }),
      distro: 'Ubuntu-clone',
      runtimeId: undefined
    })
    expect(relayedWslDirectCopies([view(), clone], environments, statuses()).size).toBe(0)
  })
})

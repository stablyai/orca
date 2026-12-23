// Whether a machine's list is current is part of what its hosts' listeners read (streams, bot
// listing, status reads), so marking and verifying it must notify them, as a new list does.
import { afterEach, expect, it, vi } from 'vitest'
import type { RelayedWslHostView } from './relayed-wsl-host-view'
import {
  forgetRelayedWslMachineContact,
  isFollowableRelayedWslHost,
  markRelayedWslMachineUnverified,
  noteRelayedWslMachinesListed,
  relayedWslContactEpoch,
  relayedWslHostsSnapshot,
  setRelayedWslHosts,
  subscribeRelayedWslHosts
} from './relayed-wsl-hosts'

const awake: RelayedWslHostView = {
  environmentId: 'relayed-wsl:win:Ubuntu',
  pairedEnvironmentId: 'win',
  pairedName: 'Desk PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}

afterEach(() => {
  noteRelayedWslMachinesListed(['win'], relayedWslContactEpoch())
  setRelayedWslHosts([])
})

it('notifies when a machine is marked unverified and when a fresh read verifies it', () => {
  setRelayedWslHosts([awake])
  const listener = vi.fn()
  const unsubscribe = subscribeRelayedWslHosts(listener)
  const before = relayedWslHostsSnapshot()

  markRelayedWslMachineUnverified('win')
  expect(listener).toHaveBeenCalledTimes(1)
  expect(relayedWslHostsSnapshot()).not.toBe(before)
  markRelayedWslMachineUnverified('win')
  expect(listener).toHaveBeenCalledTimes(1)

  noteRelayedWslMachinesListed(['win'], relayedWslContactEpoch())
  expect(listener).toHaveBeenCalledTimes(2)
  expect(isFollowableRelayedWslHost(awake)).toBe(true)
  unsubscribe()
})

it('notifies when an unchanged list verifies its machine', () => {
  setRelayedWslHosts([awake])
  markRelayedWslMachineUnverified('win')
  const listener = vi.fn()
  const unsubscribe = subscribeRelayedWslHosts(listener)
  setRelayedWslHosts([awake], ['win'], {
    machineIds: ['win'],
    readStartedAt: relayedWslContactEpoch()
  })
  expect(listener).toHaveBeenCalledTimes(1)
  expect(isFollowableRelayedWslHost(awake)).toBe(true)
  unsubscribe()
})

it('forgets a removed machine’s lost contact, so the same id paired again is not held back by it', () => {
  setRelayedWslHosts([awake])
  // Its removal drops its contact first.
  markRelayedWslMachineUnverified('win')
  setRelayedWslHosts([])
  const listener = vi.fn()
  const unsubscribe = subscribeRelayedWslHosts(listener)

  forgetRelayedWslMachineContact(['win'])
  expect(listener).toHaveBeenCalledTimes(1)
  forgetRelayedWslMachineContact(['win'])
  expect(listener).toHaveBeenCalledTimes(1)

  // Paired again: the list its new pairing reads is the one its hosts follow.
  setRelayedWslHosts([awake])
  expect(isFollowableRelayedWslHost(awake)).toBe(true)
  unsubscribe()
})

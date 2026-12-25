// A background stream on the shared control socket (a hidden window's woken session mirror) is
// idle-passive from its subscribe to its cleanup, so an idle WSL host never counts it as use.
import { describe, expect, it } from 'vitest'
import { createSharedControlSubscription } from './remote-runtime-shared-control-subscriptions'
import { closeSharedControlConnectionSubscription } from './remote-runtime-shared-control-subscription-close'
import { SharedControlRetiredRequestIds } from './remote-runtime-shared-control-retired-request-ids'
import { sendSharedControlSubscription } from '../control/remote-runtime-shared-control-send'
import type { SharedControlLogicalSubscription } from '../control/remote-runtime-shared-control-types'

function stream(idlePassive: boolean) {
  const subscription: SharedControlLogicalSubscription<unknown> = createSharedControlSubscription({
    requestId: 'req-1',
    method: 'session.tabs.subscribeAll',
    params: {},
    retainedParamsBytes: 2,
    callbacks: { onResponse: () => {}, onError: () => {} }
  })
  if (idlePassive) {
    subscription.idlePassive = true
  }
  const subscriptions = new Map([[subscription.requestId, subscription]])
  return { subscription, subscriptions }
}

function sendAndClose(idlePassive: boolean) {
  const { subscription, subscriptions } = stream(idlePassive)
  const frames: unknown[] = []
  const send = (payload: unknown): boolean => {
    frames.push(payload)
    return true
  }
  sendSharedControlSubscription({ subscriptions, subscription, deviceToken: 't', send })
  closeSharedControlConnectionSubscription({
    subscriptions,
    retiredRequestIds: new SharedControlRetiredRequestIds(),
    requestId: subscription.requestId,
    deviceToken: 't',
    send
  })
  return frames
}

describe('shared control idle-passive streams', () => {
  it('tags a background stream and its cleanup idle-passive', () => {
    const [opening, cleanup] = sendAndClose(true)
    expect(opening).toMatchObject({ method: 'session.tabs.subscribeAll', idlePassive: true })
    expect(cleanup).toMatchObject({ method: 'session.tabs.unsubscribeAll', idlePassive: true })
  })

  it("leaves a user's stream and its cleanup untagged", () => {
    const [opening, cleanup] = sendAndClose(false)
    expect(opening).not.toHaveProperty('idlePassive')
    expect(cleanup).toMatchObject({ method: 'session.tabs.unsubscribeAll' })
    expect(cleanup).not.toHaveProperty('idlePassive')
  })
})

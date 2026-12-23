import { expect, it } from 'vitest'
import { SharedControlDiagnosticsTracker } from './remote-runtime-shared-control-diagnostics'

it('publishes a close by its code and reason, without the reason Relay wrote on the wire', () => {
  const tracker = new SharedControlDiagnosticsTracker({}, () => ({
    state: 'closed',
    reconnecting: false,
    pendingRequestCount: 0,
    subscriptionCount: 0,
    reconnectAttempt: 0,
    unresponsiveSince: null
  }))
  tracker.markClose({ code: 4404, reason: 'relay_outer_4404', wireReason: 'attach-timeout' })
  expect(tracker.get().lastClose).toEqual({ code: 4404, reason: 'relay_outer_4404' })
})

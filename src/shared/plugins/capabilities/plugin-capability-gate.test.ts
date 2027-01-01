import { expect, it } from 'vitest'
import { gatePluginHostCall, type PluginGateSubject } from './plugin-capability-gate'

it('only lets a consented plugin frame with chat input access change a draft', () => {
  const call = (subject: PluginGateSubject) => gatePluginHostCall(subject, 'chat.insertInput')

  expect(call({ surface: 'panel', grantedCapabilities: ['chat:input'] }).granted).toBe(true)
  expect(call({ surface: 'editor', grantedCapabilities: ['chat:input'] }).granted).toBe(true)
  expect(call({ surface: 'panel', grantedCapabilities: ['terminal:send'] })).toMatchObject({
    granted: false,
    code: 'capability_denied'
  })
  expect(call({ surface: 'editor', grantedCapabilities: null })).toMatchObject({
    granted: false,
    code: 'consent_required'
  })
  expect(call({ surface: 'worker', grantedCapabilities: ['chat:input'] })).toMatchObject({
    granted: false,
    code: 'not_permitted'
  })
})

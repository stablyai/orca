import { describe, expect, it } from 'vitest'
import { parseManualNetworkAddress } from './manual-address'

describe('parseManualNetworkAddress hostnames', () => {
  it('accepts underscores only between hostname label characters', () => {
    for (const input of [
      'dev_box',
      'dev_box:6768',
      'My_Host.local:6768',
      'api.build_server.internal'
    ]) {
      expect(parseManualNetworkAddress(input)).toEqual({ ok: true, address: input })
    }
    for (const input of ['_box', 'box_:6768', 'dev_box.', 'dev..box', 'dev_box:0']) {
      expect(parseManualNetworkAddress(input).ok).toBe(false)
    }
  })
})

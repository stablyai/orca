import { expect, it } from 'vitest'
import { RelayOuterError } from './relay-e2ee-link'
import { relayRefusedCredential } from './shared-host-relay-link'

it('drops a kept credential only on the relay’s own refusal, not on a bare 4401 close', () => {
  expect(relayRefusedCredential(new RelayOuterError(4401, true))).toBe(true)
  expect(relayRefusedCredential(new RelayOuterError(4401, false, 'first frame timeout'))).toBe(
    false
  )
})

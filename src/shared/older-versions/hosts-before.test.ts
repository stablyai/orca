import { expect, it } from 'vitest'
import { isRefusedByHost } from './hosts-before'

// Our own servers send these; a code-only check would retry the refused call forever.
it.each([
  ['an unknown method', { code: 'method_not_found', message: 'Unknown method: a.b' }, true],
  ['a relayed refusal', { code: 'runtime_error', message: 'method_not_found' }, true],
  ['a denied teammate', { code: 'not_found', message: 'method_not_found' }, true],
  ['another failure', { code: 'runtime_error', message: 'Unknown method: a.b' }, false]
])('reads %s', (_name, error, refused) => {
  expect(isRefusedByHost(error)).toBe(refused)
})

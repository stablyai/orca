import { expect, it } from 'vitest'
import { mailboxAddresses, splitAddresses } from './email-address-list'

it.each([
  ['Team: a@x.com, "Lee, Kim" <lk@x.com>;', ['a@x.com', '"Lee, Kim" <lk@x.com>']],
  ['Undisclosed recipients:;', []],
  ['Team: a@x.com;, b@x.com, Empty: (none);', ['a@x.com', 'b@x.com']],
  [
    '"Ops: on call; nights" <o@x.com>, (re: team;) b@x.com',
    ['"Ops: on call; nights" <o@x.com>', '(re: team;) b@x.com']
  ],
  ['<@relay.x.com:a@x.com>', ['<@relay.x.com:a@x.com>']],
  ['a@x.com; b@x.com', ['a@x.com; b@x.com']],
  // A colon after an address stays in place so a draft fails on it instead of dropping an address.
  ['a@x.com Team: b@x.com;', ['a@x.com Team: b@x.com;']],
  ['<ceo@x.com> evil: e@y.com;', ['<ceo@x.com> evil: e@y.com;']]
])('splits %s into its mailboxes', (header, mailboxes) => {
  expect(splitAddresses(header)).toEqual(mailboxes)
})

it.each([
  // Validation rejects a colon after an address; reading the text after it would drop a mailbox.
  ['a@x.com Team: b@x.com;', []],
  ['a@x.com: b@x.com', []],
  ['a@x.com:', []],
  ['"a@b": x@y;', ['x@y']],
  ['Team: a@x.com, b@x.com;', ['a@x.com', 'b@x.com']],
  ['<@relay.x.com:a@x.com>', ['a@x.com']],
  ['"boss@x.com" <eve@x.com>', ['eve@x.com']]
])('reads the real addresses of %s', (header, addresses) => {
  expect(mailboxAddresses(header)).toEqual(addresses)
})

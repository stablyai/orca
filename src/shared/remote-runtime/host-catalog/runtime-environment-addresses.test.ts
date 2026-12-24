import { expect, it } from 'vitest'
import { parseServerAddress } from './runtime-environment-addresses'

it('uses the default port only when none was typed', () => {
  expect(
    ['build-box', 'build-box:80', 'build-box:80/c/path', '[::1]:80', 'build-box/c/path'].map(
      parseServerAddress
    )
  ).toEqual([
    'ws://build-box:6768/',
    'ws://build-box/',
    'ws://build-box/c/path',
    'ws://[::1]/',
    'ws://build-box:6768/c/path'
  ])
})

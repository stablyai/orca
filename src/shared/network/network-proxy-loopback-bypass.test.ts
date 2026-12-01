import { expect, it } from 'vitest'
import { withLoopbackProxyBypass } from './network-proxy'

const LOOPBACK = 'localhost,127.0.0.1,::1'

it('leaves an environment without a proxy untouched', () => {
  const env = { PATH: '/usr/bin' }

  expect(withLoopbackProxyBypass(env)).toBe(env)
})

it('adds both NO_PROXY spellings when a proxy has no bypass list', () => {
  expect(withLoopbackProxyBypass({ HTTPS_PROXY: 'http://127.0.0.1:7897' })).toMatchObject({
    NO_PROXY: LOOPBACK,
    no_proxy: LOOPBACK
  })
})

it('keeps existing bypass entries and fills only the missing loopback hosts', () => {
  expect(
    withLoopbackProxyBypass({
      HTTP_PROXY: 'http://proxy:1234',
      no_proxy: 'corp.internal, localhost'
    })
  ).toMatchObject({
    NO_PROXY: 'corp.internal,localhost,127.0.0.1,::1',
    no_proxy: 'corp.internal,localhost,127.0.0.1,::1'
  })
})

it('treats a wildcard as covered but also adds the bare IPv6 loopback next to a bracketed one', () => {
  const wildcard = { HTTPS_PROXY: 'http://proxy:1234', NO_PROXY: '*' }
  expect(withLoopbackProxyBypass(wildcard)).toBe(wildcard)

  const bracket = {
    HTTPS_PROXY: 'http://proxy:1234',
    NO_PROXY: 'localhost,127.0.0.1,[::1]'
  }
  expect(withLoopbackProxyBypass(bracket)).toMatchObject({
    NO_PROXY: 'localhost,127.0.0.1,[::1],::1',
    no_proxy: 'localhost,127.0.0.1,[::1],::1'
  })
})

it('synchronizes both spellings when each carries a different bypass list', () => {
  const env = {
    http_proxy: 'http://proxy:1234',
    NO_PROXY: 'localhost,127.0.0.1,::1',
    no_proxy: 'corp.internal'
  }

  expect(withLoopbackProxyBypass(env)).toMatchObject({
    NO_PROXY: 'localhost,127.0.0.1,::1,corp.internal',
    no_proxy: 'localhost,127.0.0.1,::1,corp.internal'
  })
})

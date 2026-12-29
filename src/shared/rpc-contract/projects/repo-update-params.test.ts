import { expect, it } from 'vitest'
import { RepoUpdate } from './repo-params'

const upstreamAfterRpc = (upstream: unknown) =>
  RepoUpdate.parse({ repo: 'id:fork', updates: { upstream } }).updates.upstream

it('keeps the GitHub Enterprise host of a fork parent and still accepts a malformed one', () => {
  expect(upstreamAfterRpc({ owner: 'acme', repo: 'api', host: 'ghe.acme.test' })).toEqual({
    owner: 'acme',
    repo: 'api',
    host: 'ghe.acme.test'
  })
  expect(upstreamAfterRpc({ owner: 'acme', repo: 'api', host: 7 })).toEqual({
    owner: 'acme',
    repo: 'api'
  })
})

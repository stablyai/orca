import { expect, it } from 'vitest'
import { listCommitMessageAgentCapabilities } from './commit-message-agent-spec'

it('limits prompt rewrite to the built-in provider with enforced tool-free policy', () => {
  expect(listCommitMessageAgentCapabilities('promptRewrite').map(({ id }) => id)).toEqual([
    'claude'
  ])
})

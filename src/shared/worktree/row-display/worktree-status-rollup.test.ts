import { expect, it } from 'vitest'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  rankWorktreeStatus
} from './worktree-status-rollup'

it('does not turn a new-session boundary into a completed turn', () => {
  const flags = createAgentPaneActivityFlags()
  const boundary = { state: 'done' as const, sessionBoundary: true }
  applyAgentPaneActivityFlags(flags, boundary)
  expect(rankWorktreeStatus('active', flags)).toBe('active')

  applyAgentPaneActivityFlags(flags, { state: 'working' })
  expect(rankWorktreeStatus('active', flags)).toBe('working')

  const completed = createAgentPaneActivityFlags()
  applyAgentPaneActivityFlags(completed, { state: 'done' })
  applyAgentPaneActivityFlags(completed, boundary)
  expect(rankWorktreeStatus('active', completed)).toBe('done')
})

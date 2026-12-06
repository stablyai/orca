import { expect, it } from 'vitest'
import { applyAgentPaneActivityFlags, createAgentPaneActivityFlags } from './worktree-status-rollup'

it('flags an approval when any pane waits on one, beside a question in another', () => {
  const flags = createAgentPaneActivityFlags()
  applyAgentPaneActivityFlags(flags, { state: 'waiting', waitKind: 'question' })
  expect(flags.hasApproval).toBe(false)
  applyAgentPaneActivityFlags(flags, { state: 'waiting', waitKind: 'approval' })
  expect(flags).toMatchObject({ hasPermission: true, hasApproval: true })
})

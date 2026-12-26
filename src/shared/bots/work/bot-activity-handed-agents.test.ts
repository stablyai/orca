import { expect, it } from 'vitest'
import { handedAgentRows } from './bot-activity-handed-agents'

it('never titles a worker with a mail heading that says the sender is not verified', () => {
  const [row] = handedAgentRows([
    {
      paneKey: 'tab:pane',
      worktreeId: 'repo::/work/fix-login',
      entry: {
        state: 'working',
        stateStartedAt: 0,
        prompt: '──── [sender not verified] From: nightly-job (status) ────\nSubject: s'
      }
    }
  ])
  expect(row?.title).toBe('fix-login')
})

import { describe, expect, it } from 'vitest'
import { proposalCreateParams, type BotProposal } from './bot-proposal'

const proposal: BotProposal = {
  name: 'Design critic',
  purpose: 'Reviews designs.',
  agent: 'claude',
  launch: { model: 'claude-opus-4-1', options: { effort: 'high' } }
}

describe('proposalCreateParams launch', () => {
  it('keeps the launch on the agent it was chosen for', () => {
    expect(proposalCreateParams(proposal, 'claude', { templatePackages: true }).launch).toEqual(
      proposal.launch
    )
  })

  it('drops the launch when the owner picks another agent', () => {
    expect(proposalCreateParams(proposal, 'codex', { templatePackages: true })).not.toHaveProperty(
      'launch'
    )
  })
})

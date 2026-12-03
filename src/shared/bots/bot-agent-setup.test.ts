import { describe, expect, it } from 'vitest'
import { botAutomationSetup } from './bot-agent-setup'

describe('Codex bot automation launch', () => {
  it('uses the live bot for fields unset in a scheduled override', () => {
    const target = {
      runsIn: 'new',
      agentSetup: { agent: 'codex', launch: { options: { effort: 'medium' } } }
    } as const
    const bot = {
      agent: 'codex' as const,
      launch: {
        model: 'model-alpha',
        options: { effort: 'xhigh', serviceTier: 'priority' }
      }
    }
    expect(botAutomationSetup(target, bot).launch).toEqual({
      model: 'model-alpha',
      options: { effort: 'medium', serviceTier: 'priority' }
    })
    expect(
      botAutomationSetup(target, {
        ...bot,
        launch: {
          model: 'model-beta',
          options: { effort: 'high', serviceTier: 'default' }
        }
      }).launch
    ).toEqual({
      model: 'model-beta',
      options: { effort: 'medium', serviceTier: 'default' }
    })
  })
})

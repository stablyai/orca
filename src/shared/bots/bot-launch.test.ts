import { describe, expect, it } from 'vitest'
import { botLaunchWithPicks } from './bot-launch'

const modelPick = (value: string) => ({ modelId: value, optionId: 'model', value })

describe('botLaunchWithPicks', () => {
  it('keeps the effort through a model pick and back', () => {
    const opus = { model: 'claude-opus-5-5', options: { effort: 'medium' } }
    const sonnet = botLaunchWithPicks('claude', opus, [modelPick('claude-sonnet-5-5')])
    expect(botLaunchWithPicks('claude', sonnet, [modelPick('claude-opus-5-5')])).toEqual(opus)
  })

  it('drops an option the new model does not offer', () => {
    const opus = { model: 'opus', options: { effort: 'medium', fastMode: 'true' } }
    expect(botLaunchWithPicks('claude', opus, [modelPick('sonnet')])).toEqual({
      model: 'sonnet',
      options: { effort: 'medium' }
    })
  })

  it('drops a value the new model does not offer', () => {
    expect(
      botLaunchWithPicks('codex', { model: 'gpt-5.6-sol', options: { effort: 'ultra' } }, [
        modelPick('gpt-5.5')
      ])
    ).toEqual({ model: 'gpt-5.5' })
  })

  it('drops an effort the agent only confirms at send', () => {
    expect(
      botLaunchWithPicks('dsh', { model: 'a', options: { effort: 'high' } }, [modelPick('b')])
    ).toEqual({ model: 'b' })
  })
})

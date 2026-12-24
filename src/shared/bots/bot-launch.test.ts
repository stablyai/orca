import { describe, expect, it } from 'vitest'
import { botLaunchWithPicks, seatOptionsAfterLaunchEdit } from './bot-launch'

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

describe('seatOptionsAfterLaunchEdit', () => {
  it("gives the seat the bot's whole launch on a model save", () => {
    const moved = (bot: Record<string, string>) =>
      seatOptionsAfterLaunchEdit('codex', { model: 'gpt-5.6-sol', effort: 'xhigh' }, bot, ['model'])
    expect(moved({ model: 'gpt-5.5' })).toEqual({ model: 'gpt-5.5' })
    expect(moved({ model: 'gpt-5.5', effort: 'low' })).toEqual({ model: 'gpt-5.5', effort: 'low' })
  })

  it("keeps the bot's own values on a model save when the catalog does not list them", () => {
    expect(
      seatOptionsAfterLaunchEdit(
        'codex',
        { model: 'gpt-5.5', effort: 'high', serviceTier: 'priority' },
        { model: 'gpt-5.6-sol', effort: 'high', serviceTier: 'priority' },
        ['model']
      )
    ).toEqual({ model: 'gpt-5.6-sol', effort: 'high', serviceTier: 'priority' })
    expect(
      seatOptionsAfterLaunchEdit(
        'opencode',
        { model: 'v/a', effort: 'high' },
        { model: 'v/b', effort: 'high' },
        ['model']
      )
    ).toEqual({ model: 'v/b', effort: 'high' })
  })

  it("keeps only the bot's own values when its model is reset", () => {
    const reset = (bot: Record<string, string>) =>
      seatOptionsAfterLaunchEdit('codex', { model: 'gpt-5.6-sol', effort: 'ultra' }, bot, ['model'])
    expect(reset({})).toEqual({})
    expect(reset({ effort: 'ultra' })).toEqual({ effort: 'ultra' })
  })

  it('applies an effort save on another model unless that model is known or able to refuse it', () => {
    const save = (agent: 'opencode' | 'kiro' | 'dsh') =>
      seatOptionsAfterLaunchEdit(
        agent,
        { model: 'v/a', effort: 'medium' },
        { model: 'v/b', effort: 'high' },
        ['effort']
      )
    expect(save('opencode')).toEqual({ model: 'v/a', effort: 'high' })
    expect(save('kiro')).toEqual({ model: 'v/a', effort: 'medium' })
    expect(save('dsh')).toEqual({ model: 'v/a', effort: 'medium' })

    const codex = (effort: string) =>
      seatOptionsAfterLaunchEdit(
        'codex',
        { model: 'gpt-5.5', effort: 'low' },
        { model: 'gpt-5.6-sol', effort },
        ['effort']
      )
    expect(codex('high')).toEqual({ model: 'gpt-5.5', effort: 'high' })
    expect(codex('ultra')).toEqual({ model: 'gpt-5.5', effort: 'low' })
  })

  it('applies a speed save to a seat that recorded the model its bot leaves unset', () => {
    const seat = { model: 'gpt-5.6-sol', effort: 'medium' }
    expect(
      seatOptionsAfterLaunchEdit('codex', seat, { serviceTier: 'priority' }, ['serviceTier'])
    ).toEqual({ ...seat, serviceTier: 'priority' })
    expect(
      seatOptionsAfterLaunchEdit(
        'codex',
        { ...seat, serviceTier: 'priority' },
        { serviceTier: 'default' },
        ['serviceTier']
      )
    ).toEqual({ ...seat, serviceTier: 'default' })
  })
})

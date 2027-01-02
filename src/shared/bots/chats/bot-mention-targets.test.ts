import { describe, expect, it } from 'vitest'
import {
  collidingBotMentionNames,
  orderActiveHostMentionBots,
  shouldShowBotMentionChipHost
} from './bot-mention-targets'

describe('shared cross-host bot mention targets', () => {
  it('places the current bot at the bottom when chat picks are supported and omits it otherwise', () => {
    const bots = [{ id: 'alpha' }, { id: 'self' }, { id: 'beta' }]
    expect(orderActiveHostMentionBots(bots, 'self', true).map((bot) => bot.id)).toEqual([
      'alpha',
      'beta',
      'self'
    ])
    expect(orderActiveHostMentionBots(bots, 'self', false).map((bot) => bot.id)).toEqual([
      'alpha',
      'beta'
    ])
    expect(orderActiveHostMentionBots(bots, null, true).map((bot) => bot.id)).toEqual([
      'alpha',
      'self',
      'beta'
    ])
  })

  it('detects cross-host mention name collisions once and checks chip host visibility in O(1)', () => {
    const noCollisionA = collidingBotMentionNames([
      { name: 'Eng Bot', hostKey: 'local' },
      { name: 'Mobile bot', hostKey: 'runtime:work-mac' }
    ])
    const noCollisionB = collidingBotMentionNames([
      { name: 'Eng Bot', hostKey: 'local' },
      { name: 'eng bot', hostKey: 'local' }
    ])
    expect(noCollisionA.size).toBe(0)
    expect(noCollisionB).toBe(noCollisionA)
    expect(shouldShowBotMentionChipHost('Mobile bot', true, noCollisionA)).toBe(false)
    expect(shouldShowBotMentionChipHost('Eng Bot', true, noCollisionB)).toBe(false)

    // Local + remote with same name (case/whitespace-insensitive): show on remote only, never local.
    const localAndRemote = collidingBotMentionNames([
      { name: ' Eng Bot ', hostKey: 'local' },
      { name: 'eng bot', hostKey: 'runtime:work-mac' },
      { name: 'Design bot', hostKey: 'runtime:work-mac' }
    ])
    expect([...localAndRemote]).toEqual(['eng bot'])
    expect(shouldShowBotMentionChipHost('Eng Bot', true, localAndRemote)).toBe(true)
    expect(shouldShowBotMentionChipHost('  ENG BOT  ', true, localAndRemote)).toBe(true)
    expect(shouldShowBotMentionChipHost('Eng Bot', false, localAndRemote)).toBe(false)
    expect(shouldShowBotMentionChipHost('Design bot', true, localAndRemote)).toBe(false)

    // Two distinct remote hosts sharing a name (no local bot with that name): show on both remotes.
    const twoRemotes = collidingBotMentionNames([
      { name: 'Release Bot', hostKey: 'runtime:west-01' },
      { name: 'Release Bot', hostKey: 'runtime:west-02' },
      { name: '   ', hostKey: 'runtime:west-01' },
      { name: '   ', hostKey: 'runtime:west-02' }
    ])
    expect([...twoRemotes]).toEqual(['release bot'])
    expect(shouldShowBotMentionChipHost('Release Bot', true, twoRemotes)).toBe(true)
    expect(shouldShowBotMentionChipHost('   ', true, twoRemotes)).toBe(false)
    expect(shouldShowBotMentionChipHost('Release Bot', true, undefined)).toBe(false)
  })
})

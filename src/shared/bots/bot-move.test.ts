import { describe, expect, it } from 'vitest'
import type { Bot } from '../bot-types'
import { applyBotUpdates } from '../rpc-contract/bots-params'
import {
  type BotMove,
  BotMoveStateError,
  botMovedRefusalText,
  botTakesWork,
  nextBotMove,
  oldBotName,
  oldBotReminderDue
} from './bot-move'

const DAY = 24 * 60 * 60 * 1000
const started = { id: 'm1', peer: 'host-b', peerBot: 'reviewer', at: 1 }

describe('a bot move', () => {
  it('takes the new side through channel, carry and package, and ends at unpack', () => {
    let move = nextBotMove(undefined, { kind: 'created', ...started })
    expect(move).toMatchObject({ role: 'moving', step: 'channel' })
    expect(() => nextBotMove(move, { kind: 'package-offered' })).toThrow(BotMoveStateError)
    move = nextBotMove(move, { kind: 'channel-confirmed', channel: 'SSH' })
    expect(move).toMatchObject({ step: 'carry', channel: 'SSH' })
    move = nextBotMove(move, { kind: 'package-offered' })
    expect(move?.step).toBe('package')
    expect(() => nextBotMove(move, { kind: 'channel-confirmed', channel: 'Drive' })).toThrow(
      BotMoveStateError
    )
    expect(nextBotMove(move, { kind: 'unpack-failed' })).toEqual(move)
    expect(nextBotMove(move, { kind: 'unpacked' })).toBeUndefined()
  })

  it('keeps what Cancel gives back on the old side, and refuses a second move', () => {
    const old = nextBotMove(undefined, {
      kind: 'start',
      name: 'reviewer',
      paused: false,
      ...started
    })
    expect(old).toMatchObject({ role: 'old', before: { name: 'reviewer', paused: false } })
    expect(() => nextBotMove(old, { kind: 'start', name: 'x', paused: false, ...started })).toThrow(
      BotMoveStateError
    )
    expect(() => nextBotMove(old, { kind: 'unpacked' })).toThrow(BotMoveStateError)
    expect(nextBotMove(old, { kind: 'cancelled' })).toBeUndefined()
  })

  it('refuses a step whose move the bot record couldn’t keep', () => {
    const move = nextBotMove(undefined, { kind: 'created', ...started })
    expect(() =>
      nextBotMove(move, { kind: 'channel-confirmed', channel: 'x'.repeat(501) })
    ).toThrow(BotMoveStateError)
    expect(() => nextBotMove(undefined, { kind: 'created', ...started, peer: '' })).toThrow(
      BotMoveStateError
    )
    expect(() => nextBotMove(undefined, { kind: 'created', ...started, id: 'a/b' })).toThrow(
      BotMoveStateError
    )
  })

  it('never lets a bot in a move take work, paused or not', () => {
    const move = nextBotMove(undefined, { kind: 'created', ...started })
    expect(botTakesWork({ paused: false })).toBe(true)
    expect(botTakesWork({ paused: false, move })).toBe(false)
    expect(botTakesWork({ paused: true })).toBe(false)
  })

  it('reminds about the old bot 7 quiet days after its package left, then every 7 days, until kept', () => {
    const old: BotMove = {
      id: 'm',
      role: 'old',
      peer: 'host-b',
      peerBot: 'reviewer',
      startedAt: 0,
      packedAt: 0
    }
    expect(oldBotReminderDue(old, 7 * DAY - 1)).toBe(false)
    expect(oldBotReminderDue(old, 7 * DAY)).toBe(true)
    const asked = nextBotMove(old, { kind: 'question', at: 5 * DAY })
    expect(oldBotReminderDue(asked, 7 * DAY)).toBe(false)
    expect(oldBotReminderDue(asked, 12 * DAY)).toBe(true)
    const reminded = nextBotMove(asked, { kind: 'reminded', at: 12 * DAY })
    expect(oldBotReminderDue(reminded, 18 * DAY)).toBe(false)
    expect(oldBotReminderDue(reminded, 19 * DAY)).toBe(true)
    expect(oldBotReminderDue(nextBotMove(reminded, { kind: 'keep' }), 100 * DAY)).toBe(false)
    // Before its package went out the move can still be cancelled: no reminder.
    expect(oldBotReminderDue({ ...old, packedAt: undefined }, 100 * DAY)).toBe(false)
  })

  it('names the old bot "<name> (old)" within the name limit', () => {
    expect(oldBotName('reviewer', 64)).toBe('reviewer (old)')
    const long = oldBotName('x'.repeat(64), 64)
    expect(long).toHaveLength(64)
    expect(long.endsWith(' (old)')).toBe(true)
    // An emoji at the cut is dropped whole, never half.
    expect(oldBotName(`a${'🎉'.repeat(31)}`, 64)).toBe(`a${'🎉'.repeat(28)} (old)`)
  })

  it('quotes the computer in the old bot’s --on hint', () => {
    const old = nextBotMove(undefined, {
      kind: 'start',
      name: 'reviewer',
      paused: false,
      ...started,
      peer: "Joe's Mac"
    })!
    expect(botMovedRefusalText('reviewer (old)', old)).toContain(`--on "Joe's Mac".`)
  })

  it('is set on the bot record by a host update and cleared by null', () => {
    const move = nextBotMove(undefined, { kind: 'created', ...started })!
    const bot = { id: 'b', name: 'reviewer', members: [] } as unknown as Bot
    const moving = applyBotUpdates(bot, { move })
    expect(moving.move).toEqual(move)
    expect(applyBotUpdates(moving, {}).move).toEqual(move)
    expect('move' in applyBotUpdates(moving, { move: null })).toBe(false)
    // One the record couldn't load back is refused at the write, never dropped on restart.
    expect(() => applyBotUpdates(bot, { move: { ...move, peer: '' } })).toThrow(BotMoveStateError)
  })
})

import { describe, expect, it } from 'vitest'
import { formatPinnedBotItemLink, parseBotDeepLink } from './bot-deep-link'

const UID = '29b3f43a-38a7-41d3-95ac-adac5e7bb227'
const HOST = 'q7Yk3o0c1mJwq2bqS8m1cVxQd0R4nF5tH6uI7oP8aZk'
const LINK = `orca://bot/owner-bot?botItem=219&itemUid=${UID}&host=${HOST}`

describe('a link to an item on another computer', () => {
  // Reading any of these without its pin would open whatever has that number, maybe on another computer.
  it.each([
    ['a computer without an item uid', `orca://bot/owner-bot?botItem=219&host=${HOST}`],
    ['an item uid without a computer', `orca://bot/owner-bot?botItem=219&itemUid=${UID}`],
    ['no number', `orca://bot/owner-bot?itemUid=${UID}&host=${HOST}`],
    ['a short computer', `orca://bot/owner-bot?botItem=219&itemUid=${UID}&host=abc`],
    ['an empty computer', `orca://bot/owner-bot?botItem=219&itemUid=${UID}&host=`],
    ['a second computer', `${LINK}&host=${HOST}`],
    ['a second uid', `${LINK}&itemUid=${UID}`],
    ['a second number', `${LINK}&botItem=1`],
    ['a uid the host would read as a number', LINK.replace(UID, '7')],
    ['a path as uid', LINK.replace(UID, '../7')],
    ['a user name', LINK.replace('//bot', '//someone:pass@bot')],
    ['a conversation', `${LINK}&conversation=slack:C1`],
    ['an unknown parameter', `${LINK}&x=1`],
    ['a fragment', `${LINK}#x`]
  ])('refuses one with %s', (_what, url) => {
    expect(parseBotDeepLink(url)).toBeNull()
  })

  it('is read whatever the case of its scheme', () => {
    expect(parseBotDeepLink(LINK.replace('orca:', 'ORCA:'))).toEqual({
      botId: 'owner-bot',
      botItem: 219,
      pin: { itemUid: UID, host: HOST }
    })
  })

  it('is never written with a part missing', () => {
    expect(formatPinnedBotItemLink('owner-bot', 219, { itemUid: UID, host: HOST })).toBe(LINK)
    expect(formatPinnedBotItemLink('owner-bot', 219, { host: HOST })).toBeNull()
    expect(formatPinnedBotItemLink('owner-bot', 219, { itemUid: UID })).toBeNull()
    expect(formatPinnedBotItemLink(undefined, 219, { itemUid: UID, host: HOST })).toBeNull()
  })
})

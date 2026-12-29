import { describe, expect, it } from 'vitest'
import { formatBotDeepLink, parseBotDeepLink } from './bot-deep-link'

const UID = '29b3f43a-38a7-41d3-95ac-adac5e7bb227'
const HOST = 'q7Yk3o0c1mJwq2bqS8m1cVxQd0R4nF5tH6uI7oP8aZk'
const LINK = `orca://bot/owner-bot?botItem=219&itemUid=${UID}&host=${HOST}`

describe('a link to an item on another computer', () => {
  it('keeps the computer and the item through a round trip', () => {
    const link = { botId: 'owner-bot', botItem: 219, itemUid: UID, host: HOST }
    expect(formatBotDeepLink(link)).toBe(LINK)
    expect(parseBotDeepLink(LINK)).toEqual(link)
  })

  it('reads a link without them as before', () => {
    expect(parseBotDeepLink('orca://bot/owner-bot?botItem=219')).toEqual({
      botId: 'owner-bot',
      botItem: 219
    })
  })

  // Dropping either would open whatever has that number, maybe on another computer.
  it.each([
    ['a short computer', `orca://bot/owner-bot?botItem=219&itemUid=${UID}&host=abc`],
    ['an empty computer', `orca://bot/owner-bot?botItem=219&itemUid=${UID}&host=`],
    ['a second computer', `${LINK}&host=${HOST}`],
    ['a uid the host would read as a number', `orca://bot/owner-bot?botItem=219&itemUid=7`],
    ['a second uid', `${LINK}&itemUid=${UID}`],
    ['a path as uid', 'orca://bot/owner-bot?botItem=219&itemUid=../7']
  ])('refuses %s', (_what, url) => {
    expect(parseBotDeepLink(url)).toBeNull()
  })
})

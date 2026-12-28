// Regression guard: bot chat phrase search must fold text locale-independently so capital-I,
// Turkish I, and curly-quote chats keep whole-phrase ranking and own-chat matches on every locale.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  matchBotChats,
  type BotChatSearchChat,
  type BotChatSearchWorker
} from './bot-chat-search'

describe.each(['tr-TR', 'en-US'])('matchBotChats phrase folding on a %s system', (systemLocale) => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const useSystemLocale = () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: Intl.LocalesArgument
    ) {
      return lower.call(this, locales ?? systemLocale)
    })
  }

  it('keeps a capital-I whole-phrase match ahead of a word-only match', async () => {
    useSystemLocale()
    const chats: BotChatSearchChat[] = [
      { chatId: 'words-only', title: 'triage incident notes' },
      { chatId: 'exact-phrase', title: 'Incident triage' }
    ]

    const result = await matchBotChats(chats, [], 'incident triage')
    expect(result.matches).toEqual([
      { chatId: 'exact-phrase', workerKeys: null },
      { chatId: 'words-only', workerKeys: null }
    ])
  })

  it('matches a capital-I chat itself instead of falling back to a lowercase worker', async () => {
    useSystemLocale()
    const chats: BotChatSearchChat[] = [{ chatId: 'chat-1', title: 'Incident triage' }]
    const workers: BotChatSearchWorker[] = [
      { key: 'worker:1', chatId: 'chat-1', title: 'check incident triage logs' }
    ]

    const result = await matchBotChats(chats, workers, 'incident triage')
    expect(result.matches).toEqual([{ chatId: 'chat-1', workerKeys: null }])
  })

  it.each([
    ['\u0130stanbul deploy', 'deploy istanbul', 'istanbul deploy'],
    ['I\u0307stanbul deploy', 'deploy istanbul', 'istanbul deploy'],
    ['I\u015f\u0131k alerts', 'alerts \u0131\u015f\u0131k', '\u0131\u015f\u0131k alerts'],
    ['Bot\u2019s deploy', "deploy bot's", "bot's deploy"]
  ])(
    'ranks %j ahead of word-only %j when searching %j',
    async (phraseTitle, wordOnlyTitle, query) => {
      useSystemLocale()
      const chats: BotChatSearchChat[] = [
        { chatId: 'words-only', title: wordOnlyTitle },
        { chatId: 'exact-phrase', title: phraseTitle }
      ]

      const result = await matchBotChats(chats, [], query)
      expect(result.matches).toEqual([
        { chatId: 'exact-phrase', workerKeys: null },
        { chatId: 'words-only', workerKeys: null }
      ])
    }
  )
})

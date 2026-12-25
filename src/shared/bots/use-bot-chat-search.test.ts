// @vitest-environment happy-dom
// An open search keeps its answer while the list changes under it.
import * as React from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { BotChatTreeChat } from './bot-chat-tree'
import { createBotChatSearchHook } from './use-bot-chat-search'

const useBotChatSearch = createBotChatSearchHook(React)
const chat = (pinned: boolean): BotChatTreeChat => ({
  chatId: 'a',
  title: 'Release notes',
  origin: 'side',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: 0,
  failedTotal: 0,
  pinned
})

it('shows a chat pinned or unpinned during a search as it is now', async () => {
  const ask = async () => ({
    chats: [chat(false)],
    matches: [{ chatId: 'a', workerKeys: null }],
    more: 0
  })
  const { result, rerender } = renderHook(({ chats }) => useBotChatSearch(ask, chats, 'release'), {
    initialProps: { chats: [chat(false)] }
  })
  const pinned = () => result.current?.hits.map((hit) => hit.chat.pinned)
  await waitFor(() => expect(pinned()).toEqual([false]))
  rerender({ chats: [chat(true)] })
  expect(pinned()).toEqual([true])
  rerender({ chats: [chat(false)] })
  expect(pinned()).toEqual([false])
})

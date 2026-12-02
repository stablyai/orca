import type { BotChatTreePlaced } from './bot-chat-tree-model'

/** Chats that are already a placed Dispatch's worker, so the tree lists each session once. */
export function dispatchWorkerChatIds(placed: readonly BotChatTreePlaced[]): ReadonlySet<string> {
  return new Set(
    placed.flatMap(({ dispatch, chatId }) =>
      dispatch.workerSessionId && dispatch.workerSessionId !== chatId
        ? [dispatch.workerSessionId]
        : []
    )
  )
}

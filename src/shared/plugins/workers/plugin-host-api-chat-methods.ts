import { z } from 'zod'
import { isOrcaSessionId } from '../../agent-session/identity/orca-session-address'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.11: your native chats, by the `chatId` `agents.list` gives. */

export const PLUGIN_CHAT_ID_MAX_LENGTH = 128

const chatParams = lazyZodSchema(() =>
  z.strictObject({
    /** The chat, as `agents.list` gives its `chatId` (the `orcaSessionId` of a chat in
     *  `orca agent list --json`); not the agent's own `sessionId`. */
    chatId: z.string().max(PLUGIN_CHAT_ID_MAX_LENGTH).refine(isOrcaSessionId, 'not a chat id')
  })
)
const chatOpenResult = lazyZodSchema(() =>
  z.object({
    /** False when no Orca window took the request, or a newer `chat.open` won. */
    shown: z.boolean()
  })
)
const chatCloseResult = lazyZodSchema(() => z.object({ closed: z.literal(true) }))

export const PLUGIN_CHAT_ACTIONS_API = {
  'chat.open': spec({
    summary:
      "Shows one of your chats in Orca's window: reopens its tab if it was closed, then selects it, switching workspace if needed. Never sends anything, starts its agent, raises a window over another app or moves a phone. Desktop app only. `conflict` when opening it could start its agent again (a message or other agents' mail is waiting, or it stopped at a usage limit); `action_failed` for an unknown chat, an agent in a terminal (use `terminal.focus`), and chats of Orca's own agents or teammates. At most 30 calls a minute.",
    since: 11,
    scope: 'any-workspace',
    capability: 'chat:open',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: chatParams,
    result: chatOpenResult
  }),
  'chat.close': spec({
    summary:
      'Closes an idle chat of the focused workspace: its agent stops and its tab goes, while its history stays and `chat.open` brings it back. Succeeds when it is already closed. `conflict` leaves it open: it is working, starting, waiting for an answer, to continue or for a wakeup due soon, has a message or worker outstanding, is a worker or answers another app, or its tab is pinned. `action_failed` for any other chat, as for `chat.open`. At most 20 calls a minute.',
    since: 11,
    scope: 'active-workspace',
    capability: 'chat:close',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: chatParams,
    result: chatCloseResult
  })
}

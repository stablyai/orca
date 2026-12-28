import * as z from 'zod'
import { fitsLarkPlainMessage, LARK_PLAIN_LIMIT } from '../../connectors/lark-message-size'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ConnectorReview } from '../../connector-review-contract'
import { CONNECTOR_SOURCES } from '../../connectors/external-conversation-link'
import {
  CONNECTOR_ACTION_VERBS,
  CONNECTOR_REPLY_MAX_FILES,
  ConnectorActionArgs
} from '../../connector-action-contract'

/** Why `connector.reply` refused; connector_unavailable comes after the host's own retries. */
export const CONNECTOR_REPLY_ERROR_CODES = [
  'not_a_cloud_conversation',
  'no_current_turn',
  'connector_not_connected',
  'not_this_hosts_thread',
  'connector_unavailable',
  // A local chat's reply could not be saved to the reply outbox (e.g. read-only journal).
  'reply_not_saved',
  // A bot's Chat, which answers whichever direct message wrote last; its final message still posts.
  'bot_chat_reply',
  // The chat's conversation names a bot that is gone, off, or lives in another home.
  'not_this_bots_conversation',
  // Asked with pagesAsFiles: the text holds a whole HTML page, which Slack gets as an .html file.
  'html_document_as_file',
  // Asked with files on a cloud conversation: CLI uploads direct to Orca Cloud instead.
  'cloud_files_redirect'
] as const

export const CONNECTOR_REPLY_HTML_PAGE_AS_FILE =
  'html_document_as_file' satisfies (typeof CONNECTOR_REPLY_ERROR_CODES)[number]
export const CONNECTOR_REPLY_CLOUD_FILES =
  'cloud_files_redirect' satisfies (typeof CONNECTOR_REPLY_ERROR_CODES)[number]

// What a reply answers when its host can't post for anyone: an SSH relay, an older host, or connectors off or signed out.
export const CONNECTOR_REPLY_UNAVAILABLE =
  "Replies aren't available from this host yet; the agent's final message is posted to the thread when the turn ends."

const createReplyText = () => ({
  // A distinct field makes hosts without plain delivery refuse missing text rather than post a card.
  larkPlainText: z.string().refine(fitsLarkPlainMessage, LARK_PLAIN_LIMIT).optional(),
  replyId: z.string().min(1, 'Missing reply id'),
  text: z.string().min(1, 'Missing text').optional(),
  files: z
    .array(z.object({ path: z.string().min(1), name: z.string().min(1) }))
    .min(1)
    .max(CONNECTOR_REPLY_MAX_FILES)
    .optional(),
  // Inline notes on the pull request the conversation is on; elsewhere they follow the text.
  review: ConnectorReview.optional(),
  // The caller can send a whole HTML page as a file; only then may Slack text holding one be refused.
  pagesAsFiles: z.literal(true).optional()
})

/** An agent's reply to its conversation's thread, from the pane or native chat it runs in; one replyId posts at most once. */
export const ConnectorReply = lazyZodSchema(() =>
  z
    .union([
      z.object({ paneKey: z.string().min(1, 'Missing pane key'), ...createReplyText() }),
      z.object({ sessionId: z.string().min(1, 'Missing session id'), ...createReplyText() })
    ])
    .refine(
      (value) =>
        value.larkPlainText === undefined ||
        !(value.text || value.files || value.review || value.pagesAsFiles),
      { message: 'Plain replies take text alone' }
    )
    .refine((value) => Boolean(value.larkPlainText || value.text || value.files?.length), {
      message: 'Missing text or files'
    })
)

/** A bot's shared verb in a source, from one of its chats; `source` scopes routing and resolution strictly to one app. */
export const ConnectorAct = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1, 'Missing session id'),
      source: z.enum(CONNECTOR_SOURCES).optional(),
      verb: z.enum([...CONNECTOR_ACTION_VERBS, 'capabilities', 'places', 'reply']),
      ref: z.string().min(1).max(2048).optional(),
      // reply, with upload: the file behind the slot, for this host alone.
      localPath: z.string().min(1).max(4096).optional(),
      args: ConnectorActionArgs.default({})
    })
    .refine(({ args, source, verb }) => !args.plain || (source === 'lark' && verb === 'post'), {
      message: '--plain is only for Feishu / Lark posts'
    })
    .refine(
      ({ args, localPath }) =>
        !args.plain ||
        (localPath === undefined &&
          Object.keys(args).every((key) => key === 'plain' || key === 'text' || key === 'postId')),
      { message: 'Plain posts take text alone' }
    )
    .refine(({ args }) => !args.plain || fitsLarkPlainMessage(args.text ?? ''), {
      message: LARK_PLAIN_LIMIT
    })
)

/** Where the calling bot chat's running turn started, for a worker start to name. */
export const ConnectorWakeReplyPlace = lazyZodSchema(() =>
  z.object({
    sessionId: z.string().min(1, 'Missing session id')
  })
)

/** `orca bot reply --react`: an emoji on the message that woke the calling bot's run. */
export const ConnectorReact = lazyZodSchema(() =>
  z.object({
    sessionId: z.string().min(1, 'Missing session id'),
    emoji: z.string().min(1).max(100)
  })
)

export const ConnectorLeaveThread = lazyZodSchema(() =>
  z.object({
    sessionId: z.string().min(1, 'Missing session id')
  })
)

const createMirrorChat = () => ({ sessionId: z.string().min(1, 'Missing session id') })

/** A bot's Slack thread chat: post the owner's next messages there too, or keep them in Orca. */
export const ConnectorSlackMirrorSet = lazyZodSchema(() =>
  z.object({ ...createMirrorChat(), on: z.boolean() })
)

/** One Orca-typed message's post to the thread: Retry, Dismiss or Delete from Slack. */
export const ConnectorSlackMirrorPost = lazyZodSchema(() =>
  z.object({
    ...createMirrorChat(),
    itemId: z.string().min(1, 'Missing item id'),
    action: z.enum(['retry', 'dismiss', 'delete'])
  })
)

/** What the cloud says of the chat's thread for its menu. */
export const ConnectorSlackMirrorStatus = lazyZodSchema(() => z.object(createMirrorChat()))

/** `orca bot post --to owner`: post first to a bot's paired owner DM. */
export const ConnectorPostOwner = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1).optional(),
    callerSessionId: z.string().min(1).optional(),
    postId: z.string().min(1, 'Missing post id'),
    text: z.string().min(1, 'Missing text')
  })
)

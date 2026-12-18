import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'
import { TERMINAL_PROMPT_QUEUE_MAX_TEXT_LENGTH } from '../../terminal/prompt-queue/terminal-prompt-queue-contract'

const itemId = () => z.string().min(1).max(200)
const queuedText = () => z.string().max(TERMINAL_PROMPT_QUEUE_MAX_TEXT_LENGTH)
const editor = () => z.string().min(1).max(200)

/** One person's change to the queue of the pane at host tab `tabId`, leaf `leafId`. */
export const TerminalUpdatePromptQueue = lazyZodSchema(() =>
  z.object({
    tabId: requiredString('Missing tab id'),
    leafId: requiredString('Missing leaf id'),
    op: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('enqueue'), text: queuedText() }),
      z.object({ kind: z.literal('remove'), itemId: itemId() }),
      z.object({ kind: z.literal('move-to-front'), itemId: itemId() }),
      z.object({ kind: z.literal('begin-edit'), itemId: itemId(), subscriberId: editor() }),
      z.object({
        kind: z.literal('save-edit'),
        itemId: itemId(),
        text: queuedText(),
        subscriberId: editor()
      }),
      z.object({ kind: z.literal('cancel-edit'), itemId: itemId(), subscriberId: editor() }),
      z.object({ kind: z.literal('pause') }),
      z.object({ kind: z.literal('resume') }),
      z.object({
        kind: z.literal('resolve-uncertain'),
        itemId: itemId(),
        outcome: z.enum(['sent', 'not-sent'])
      })
    ])
  })
)

/** `subscriberId` names this client's edit locks: taken only while it subscribes, released when its last subscription ends. */
export const TerminalSubscribePromptQueues = lazyZodSchema(() =>
  z.object({ subscriberId: z.string().min(1).max(200).optional() })
)

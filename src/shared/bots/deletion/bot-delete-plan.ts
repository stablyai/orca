import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** What deleting a bot does on its computer: read before the person is asked, and sent back as confirmed. */
export const BotDeletePlanSchema = lazyZodSchema(() =>
  z.object({
    /** Others it is shared with lose their chats with it too. */
    shared: z.boolean(),
    /** `gone`: moved or deleted by hand earlier. The last three stay where they are: this computer has no
     *  Trash, a project or workspace is inside, or it can't be shown to be this bot's. */
    folder: z.enum(['trash', 'recycle-bin', 'gone', 'no-trash', 'in-use', 'not-its-own']),
    /** Agents whose own copy of these chats stays; Claude Code's and Codex's go too. */
    agentsKeepingCopies: z.array(z.string()),
    /** The chats that go, so one more is asked about again. */
    chats: z.array(z.string())
  })
)
export type BotDeletePlan = z.infer<typeof BotDeletePlanSchema>

/** Finding the agents' copies can read tens of thousands of files, and the host goes on when nobody waits. */
export const BOT_DELETE_REPLY_TIMEOUT_MS = 10 * 60_000

/** `changed`: not what was confirmed any more, so nothing was deleted and the person is asked again. */
export type BotDeleted = {
  deleted: boolean
  changed?: BotDeletePlan
  /** Agents that may still have a copy: it is in use, or couldn't be read or deleted. */
  copiesLeft?: string[]
}

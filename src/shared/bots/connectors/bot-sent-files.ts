// The files an assistant sent to its chat app while it worked, as the row its Orca chat keeps of the send.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { AgentJournalStatusItem } from '../../agent-session/journal/agent-session-journal-types'

export const BOT_SENT_FILES_FRAME_KIND = 'bot-sent-files.v1'

/** `path` is the chat's own copy; a file it couldn't keep has only its name. */
const SentFilesSchema = lazyZodSchema(() =>
  z.array(z.object({ name: z.string(), path: z.string().optional() }))
)
export type SentFiles = z.infer<typeof SentFilesSchema>

/** The files a status row or its block carries in its frame. */
export function sentFilesInFrame(frame: AgentJournalStatusItem['providerFrame']): SentFiles | null {
  if (frame?.provider !== 'orca' || frame.kind !== BOT_SENT_FILES_FRAME_KIND) {
    return null
  }
  try {
    return SentFilesSchema.parse(JSON.parse(frame.payload.head))
  } catch {
    return null
  }
}

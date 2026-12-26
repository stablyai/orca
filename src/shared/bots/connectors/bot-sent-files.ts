// The files an assistant sent to its chat app while it worked, as the row its Orca chat keeps of the send.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { AgentJournalStatusItem } from '../../agent-session/journal/agent-session-journal-types'
import { isAgentInlineImagePath } from '../../native-chat/input/composer/agent-inline-image-types'

export const BOT_SENT_FILES_FRAME_KIND = 'bot-sent-files.v1'

/** `path` is the chat's own copy; a file too big to keep has only its name. */
const SentFilesSchema = lazyZodSchema(() =>
  z.array(z.object({ name: z.string(), path: z.string().optional() })).min(1)
)
type SentFiles = z.infer<typeof SentFilesSchema>
export type BotSentFiles = { words?: string; files: SentFiles }

const sentLine = (files: SentFiles) => `Sent ${files.map(({ name }) => name).join(', ')}`

export function botSentFilesText({ words, files }: BotSentFiles): string {
  return words ? `${words}\n\n${sentLine(files)}` : sentLine(files)
}

/** The files a status row or its block carries in its frame, and the words before them in its text. */
export function botSentFilesOf(
  row: Partial<Pick<AgentJournalStatusItem, 'text' | 'providerFrame'>>
): BotSentFiles | null {
  if (row.providerFrame?.kind !== BOT_SENT_FILES_FRAME_KIND) {
    return null
  }
  try {
    const files = SentFilesSchema.parse(JSON.parse(row.providerFrame.payload.head))
    const words = row.text?.slice(0, -sentLine(files).length).trimEnd()
    return { ...(words ? { words } : {}), files }
  } catch {
    return null
  }
}

export function botSentFileKinds(sent: BotSentFiles) {
  const images: { type: 'image-ref'; path: string }[] = []
  const files: (BotSentFiles['files'][number] & { key: string })[] = []
  for (const [index, file] of sent.files.entries()) {
    if (file.path && isAgentInlineImagePath(file.path)) {
      images.push({ type: 'image-ref', path: file.path })
    } else {
      files.push({ ...file, key: file.path ?? `${index}:${file.name}` })
    }
  }
  return { images, files }
}

// The files an assistant sent to its chat app while it worked, as the row its Orca chat keeps of the send.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { AgentJournalStatusItem } from '../../agent-session/journal/agent-session-journal-types'
import { isAgentInlineImagePath } from '../../native-chat/input/composer/agent-inline-image-types'

export const BOT_SENT_FILES_FRAME_KIND = 'bot-sent-files.v1'

/** `path` is the chat's own copy; a file it couldn't keep has only its name. */
const SentFilesSchema = lazyZodSchema(() =>
  z.array(z.object({ name: z.string(), path: z.string().optional() }))
)
type SentFiles = z.infer<typeof SentFilesSchema>
export type BotSentFiles = { words: string; files: SentFiles }

export const botSentFilesText = (files: SentFiles, words = ''): string =>
  `${words}\n\nSent ${files.map(({ name }) => name).join(', ')}`.trimStart()

/** The files a status row or its block carries in its frame, and the words before them in its text. */
export function botSentFilesOf(
  row: Partial<Pick<AgentJournalStatusItem, 'text' | 'providerFrame'>>
): BotSentFiles | null {
  const { text = '', providerFrame: frame } = row
  if (frame?.provider !== 'orca' || frame.kind !== BOT_SENT_FILES_FRAME_KIND) {
    return null
  }
  try {
    const files = SentFilesSchema.parse(JSON.parse(frame.payload.head))
    const line = botSentFilesText(files)
    // A client's copy of a very long text ends early, without the line.
    return { words: text.endsWith(line) ? text.slice(0, -line.length).trimEnd() : text, files }
  } catch {
    return null
  }
}

export function botSentFileKinds(sent: BotSentFiles) {
  const keyed = sent.files.map((file, index) => ({ ...file, key: `${index}` }))
  const images = keyed.flatMap(({ path, key }) =>
    path && isAgentInlineImagePath(path) ? [{ type: 'image-ref' as const, path, key }] : []
  )
  return { images, files: keyed.filter(({ key }) => !images.some((image) => image.key === key)) }
}

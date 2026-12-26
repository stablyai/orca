// The files an assistant sent to its chat app while it worked, as the row its Orca chat keeps of the send.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../../agent-session/journal/agent-session-journal-types'
import { isAgentInlineImagePath } from '../../native-chat/input/composer/agent-inline-image-types'

export const BotSentFilesSchema = lazyZodSchema(() =>
  z.object({
    words: z.string().optional(),
    /** `path` is the chat's own copy; a file too big to keep has only its name. */
    files: z.array(z.object({ name: z.string(), path: z.string().optional() })).min(1)
  })
)
export type BotSentFiles = z.infer<typeof BotSentFilesSchema>

/** Older clients paint `text`, so it holds the words and names, never a path. */
export function botSentFilesBody(
  sent: BotSentFiles
): AgentJournalPlainStatusItem & { botSentFiles: BotSentFiles } {
  const names = `Sent ${sent.files.map(({ name }) => name).join(', ')}`
  return {
    kind: 'status',
    text: sent.words ? `${sent.words}\n\n${names}` : names,
    presentation: 'bot-sent-files',
    botSentFiles: sent
  }
}

export function botSentFilesOf(body: AgentJournalItemBody): BotSentFiles | null {
  return 'botSentFiles' in body
    ? (BotSentFilesSchema.safeParse(body.botSentFiles).data ?? null)
    : null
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

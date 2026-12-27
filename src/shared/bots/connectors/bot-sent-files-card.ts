// Apart from bot-sent-files, so the chat history workers don't load what only the card needs.
import type { AgentJournalStatusItem } from '../../agent-session/journal/agent-session-journal-types'
import { isAgentInlineImagePath } from '../../native-chat/input/composer/agent-inline-image-types'
import { sentFilesInFrame, type SentFiles } from './bot-sent-files'

export type BotSentFiles = { words: string; files: SentFiles }

export const botSentFilesText = (files: SentFiles, words = ''): string =>
  `${words}\n\nSent ${files.map(({ name }) => name).join(', ')}`.trimStart()

/** A row's files, and the words before them in its text. */
export function botSentFilesOf({
  text = '',
  providerFrame
}: Partial<Pick<AgentJournalStatusItem, 'text' | 'providerFrame'>>): BotSentFiles | null {
  const files = sentFilesInFrame(providerFrame)
  if (!files) {
    return null
  }
  const line = botSentFilesText(files)
  // A client's copy of a very long text ends early, without the line.
  return { words: text.endsWith(line) ? text.slice(0, -line.length).trimEnd() : text, files }
}

export function botSentFileKinds(sent: BotSentFiles) {
  const keyed = sent.files.map((file, index) => ({ ...file, key: `${index}` }))
  const images = keyed.flatMap(({ path, key }) =>
    path && isAgentInlineImagePath(path) ? [{ type: 'image-ref' as const, path, key }] : []
  )
  return { images, files: keyed.filter(({ key }) => !images.some((image) => image.key === key)) }
}

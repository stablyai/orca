export const BOT_CHAT_DOCUMENTS_CONFIG = 'chat-documents.json'
export const BOT_CHAT_RECORDS_DIRECTORY = '대화 기록'
export const BOT_CHAT_NOTE = 'Meeting Note.md'
export const BOT_CHAT_NOTE_BODY = 'Meeting Note · 본문.md'
export const BOT_CHAT_RESULTS = '결과물.md'

export type BotChatDocuments = {
  bodyPath: string | null
  legacyHomeSessionId: string | null
  resultsListPath: string
  resultsRevision: string | null
  homeFolder: string
  trailingBrowserTabId?: string
}

/** Frontmatter is metadata, including in a note with no first episode yet. */
export function meetingNoteBody(source: string): string {
  const text = source.replace(/^\uFEFF/u, '')
  if (!/^---\r?\n/u.test(text)) {
    return text
  }
  const end = /^---\r?$/gmu
  end.lastIndex = text.indexOf('\n') + 1
  const match = end.exec(text)
  if (!match) {
    throw new Error('Meeting note frontmatter is not closed')
  }
  return text.slice(match.index + match[0].length).replace(/^\r?\n/u, '')
}

/** This is the stable tab ID, or the stable browser workspace ID exposed by browser list. */
export function trailingBrowserTab<T extends { id: string; entityId: string; contentType: string }>(
  tabs: readonly T[],
  anchorId: string | undefined
): T | undefined {
  return anchorId
    ? tabs.find(
        (tab) => tab.contentType === 'browser' && (tab.id === anchorId || tab.entityId === anchorId)
      )
    : undefined
}

/** Preserve relative order and leave the existing array intact once the anchor is in place. */
export function withTrailingBrowser(order: string[], anchorId: string): string[] {
  return order.at(-1) === anchorId || !order.includes(anchorId)
    ? order
    : [...order.filter((id) => id !== anchorId), anchorId]
}

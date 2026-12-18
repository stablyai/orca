// What one item ended at in a run of the bot's writes, which picks the sentence its note line says.
import type { BotItemNoteEntry } from './bot-item-note'
import { botItemQuestionLine } from './bot-item-ask'
import { isBotItemSessionWord } from './bot-item-session-ref'
import { botItemLinkName } from './bot-item-link-names'
import type { BotItemCommentImage, BotItemStatus } from './bot-items'
import { stripSentImagePromptMarkers } from '../native-chat/transcript/images/native-chat-sent-image-prompt-markers'

/** The question and images of a single-item bot ask note, for cards that preview it in chat. */
export type BotItemNoteAskPreview = {
  questionId?: string
  question: string
  images?: BotItemCommentImage[]
}

/** Where a sentence's chips go: the translated sentence splits there into lead and tail. */
export const NOTE_LINE_ITEMS = '\uE000'
/** Where the acting chat's chip goes, before the items' chips. */
export const NOTE_LINE_CHAT = '\uE001'
/** Where the one link's name goes, just before the items. */
export const NOTE_LINE_LINK = '\uE002'

export type BotItemNoteLineChat = { chatId: string; name: string; after: string; home?: true }
export type BotItemNoteLineLink = { name: string; after: string; dispatchId?: string }

export type NoteLineAround = {
  lead: string
  chat?: BotItemNoteLineChat
  link?: BotItemNoteLineLink
  tail?: string
}

/** A translated whole sentence ("Added and moved {{items}} to {{status}}") split around its chips. */
export function splitNoteLineAround(
  sentence: string,
  chat?: Omit<BotItemNoteLineChat, 'after'>,
  named?: { name: string | null; dispatchId?: string }
): NoteLineAround {
  const linkName = named?.name ?? undefined
  const [head = '', rest = ''] = sentence.split(NOTE_LINE_ITEMS)
  const tail = (chat ? rest.replace(NOTE_LINE_CHAT, chat.name) : rest).replace(
    NOTE_LINE_LINK,
    linkName ?? ''
  )
  const [lead = '', after] = head.split(NOTE_LINE_CHAT)
  const byChat = chat && after !== undefined
  const [before = '', afterLink] = (byChat ? after : lead).split(NOTE_LINE_LINK)
  return {
    lead: (byChat ? lead.replace(NOTE_LINE_LINK, linkName ?? '') : before).trim(),
    ...(byChat ? { chat: { ...chat, after: before.trim() } } : {}),
    ...(linkName !== undefined && afterLink !== undefined
      ? {
          link: {
            name: linkName,
            after: afterLink.trim(),
            ...(named?.dispatchId ? { dispatchId: named.dispatchId } : {})
          }
        }
      : {}),
    ...(tail.trim() ? { tail: tail.trim() } : {})
  }
}

export function botItemNoteAskPreview(
  entries: readonly BotItemNoteEntry[]
): BotItemNoteAskPreview | undefined {
  const commented =
    entries.findLast(
      (entry): entry is Extract<BotItemNoteEntry, { event: 'commented' }> =>
        entry.event === 'commented' && entry.question !== undefined
    ) ??
    entries.findLast(
      (entry): entry is Extract<BotItemNoteEntry, { event: 'commented' }> =>
        entry.event === 'commented'
    )
  if (!commented) {
    return undefined
  }
  const images = commented.images?.length ? commented.images : undefined
  const question = botItemQuestionLine(
    stripSentImagePromptMarkers(commented.question?.text ?? commented.text, images?.length ?? 0)
  )
  if (!question && !images) {
    return undefined
  }
  return {
    question,
    ...(images ? { images } : {})
  }
}

export type BotAct =
  | { act: 'none' | 'ask' | 'done' | 'canceled' | 'comment' | 'update' }
  | { act: 'move'; to: BotItemStatus }
  | { act: 'link'; link: LinkedWords }

/** What one item ended at in a run of the bot's writes: its last status, prefixed with "Added" when
 *  the run made it. A round trip back to where it started isn't a move; an ask is Needs you with its
 *  question (the write puts the comment just before the move) or a comment after it. Comments, links
 *  and edits show only when the status didn't change. */
export function botAct(
  entries: readonly BotItemNoteEntry[],
  t?: (key: string, fallback: string) => string
): { added: boolean } & BotAct {
  const made = entries.find((entry) => entry.event === 'made')
  const moves = entries.flatMap((entry, index) => (entry.event === 'status' ? [index] : []))
  const firstMove = moves.length > 0 ? entries[moves[0]!]! : null
  const start = made
    ? made.status
    : firstMove?.event === 'status'
      ? firstMove.from
      : entries.at(-1)!.status
  const lastMove = moves.at(-1)
  const final = lastMove === undefined ? start : entries[lastMove]!.status
  const settledAt = lastMove ?? (made ? entries.indexOf(made) : -1)
  const asked =
    final === 'needs_you' &&
    entries.some(
      (entry, index) =>
        entry.event === 'commented' &&
        (index > settledAt || (lastMove !== undefined && index === lastMove - 1))
    )
  const added = made !== undefined
  // Asking again while already Needs you is still a question.
  if (asked && (added || lastMove !== undefined)) {
    return { added, act: 'ask' }
  }
  if (final !== start) {
    return final === 'done' || final === 'canceled'
      ? { added, act: final }
      : { added, act: 'move', to: final }
  }
  if (added) {
    return { added, act: 'none' }
  }
  if (entries.some((entry) => entry.event === 'commented')) {
    return { added, act: 'comment' }
  }
  const link = linkedWords(entries, t)
  return link ? { added, act: 'link', link } : { added, act: 'update' }
}

/** `dispatchId`: the one link's worker, when it is one. */
type LinkedWords = { count: number; name: string | null; dispatchId?: string }

/** The links a write added: the one link's short name, or how many. */
function linkedWords(
  entries: readonly BotItemNoteEntry[],
  t?: (key: string, fallback: string) => string
): LinkedWords | null {
  const names = new Map<string, string | null>()
  for (const entry of entries) {
    if (entry.event !== 'linked') {
      continue
    }
    for (const ref of entry.refs) {
      // An older note has no names: its PRs read #n.
      const name =
        t && isBotItemSessionWord(ref)
          ? t('bots.items.link.sessionName', 'Agent session')
          : (entry.names?.[ref] ??
            botItemLinkName(ref, { homeRepo: null, workerTitle: () => null }))
      names.set(ref, name)
    }
  }
  const [only] = names.values()
  if (only === undefined) {
    return null
  }
  const [ref = ''] = names.keys()
  return names.size === 1 && ref.startsWith('dispatch:')
    ? { count: 1, name: only, dispatchId: ref.slice('dispatch:'.length) }
    : { count: names.size, name: names.size === 1 ? only : null }
}

/** On the phone every question has its own tappable preview, even a repeat without a status move. */
export function separateBotQuestions(
  entries: readonly BotItemNoteEntry[],
  act: ReturnType<typeof botAct>,
  sentence: (act: ReturnType<typeof botAct>) => NoteLineAround
) {
  const questions = entries.filter((entry) => entry.event === 'commented' && entry.question)
  const previews = questions.length
    ? questions.map((entry) => {
        const preview = botItemNoteAskPreview([entry])
        return preview && entry.event === 'commented'
          ? { ...preview, questionId: entry.question?.id }
          : preview
      })
    : act.act === 'ask'
      ? [botItemNoteAskPreview(entries)]
      : []
  const { uid, number, title, status } = entries.at(-1)!
  return previews.map((askPreview, index) => ({
    kind: 'line' as const,
    ...sentence({ act: 'ask', added: act.added && index === 0 }),
    items: [{ uid, number, title, status }],
    askPreview
  }))
}

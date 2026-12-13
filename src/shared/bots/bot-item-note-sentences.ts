// The translated sentences an item note line is made of, split around its chips.
import type { BotItemNoteChat } from './bot-item-note'
import { botItemStatusName } from './bot-item-status-name'
import {
  NOTE_LINE_ITEMS as ITEMS,
  NOTE_LINE_LINK as LINK,
  splitNoteLineAround as around,
  type BotAct,
  type NoteLineAround as Around
} from './bot-item-note-acts'

export type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** The line's words: one whole-sentence key per result. */
export function botSentence({ added, ...act }: { added: boolean } & BotAct, t: Translate): Around {
  switch (act.act) {
    case 'move': {
      const status = botItemStatusName(act.to, t)
      return around(
        added
          ? t('bots.items.chat.addedAndMoved', 'Added and moved {{items}} to {{status}}', {
              items: ITEMS,
              status
            })
          : t('bots.items.chat.moved', 'Moved {{items}} to {{status}}', { items: ITEMS, status })
      )
    }
    case 'ask':
      return around(
        added
          ? t('bots.items.chat.addedAndAsked', 'Added and asked you about {{items}}', {
              items: ITEMS
            })
          : t('bots.items.chat.askedYou', 'Asked you about {{items}}', { items: ITEMS })
      )
    case 'done':
      return around(
        added
          ? t('bots.items.chat.addedAndDone', 'Added and marked {{items}} done', { items: ITEMS })
          : t('bots.items.chat.marked', 'Marked {{items}} done', { items: ITEMS })
      )
    case 'canceled':
      return around(
        added
          ? t('bots.items.chat.addedAndCanceled', 'Added and canceled {{items}}', { items: ITEMS })
          : t('bots.items.chat.canceled', 'Canceled {{items}}', { items: ITEMS })
      )
    case 'none':
      return around(t('bots.items.chat.added', 'Added {{items}}', { items: ITEMS }))
    case 'comment':
      return around(t('bots.items.chat.commented', 'Commented on {{items}}', { items: ITEMS }))
    case 'update':
      return around(t('bots.items.chat.updated', 'Updated {{items}}', { items: ITEMS }))
    case 'link':
      return around(
        act.link.count > 1
          ? t('bots.items.chat.linkedMany', 'Linked {{count}} links to {{items}}', {
              items: ITEMS,
              count: act.link.count
            })
          : t('bots.items.chat.linked', 'Linked {{link}} to {{items}}', {
              items: ITEMS,
              link: act.link.name === null ? t('bots.items.chat.aWorker', 'a worker') : LINK
            }),
        undefined,
        act.link
      )
  }
}

/** Another chat's write, the sentence naming it: as a chip (`CHAT`) or, for a chat gone or unnamed
 *  in an older note, as words. Its writes never add the item, which the asking chat's mail does. */
export function chatSentence(act: BotAct, chat: string, t: Translate): string {
  const v = { items: ITEMS, chat }
  switch (act.act) {
    case 'move':
      return t('bots.items.chat.byChat.moved', '{{chat}} moved {{items}} to {{status}}', {
        ...v,
        status: botItemStatusName(act.to, t)
      })
    case 'ask':
      return t('bots.items.chat.byChat.askedYou', '{{chat}} asked you about {{items}}', v)
    case 'done':
      return t('bots.items.chat.byChat.marked', '{{chat}} marked {{items}} done', v)
    case 'canceled':
      return t('bots.items.chat.byChat.canceled', '{{chat}} canceled {{items}}', v)
    case 'none':
      return t('bots.items.chat.byChat.added', '{{chat}} added {{items}}', v)
    case 'comment':
      return t('bots.items.chat.byChat.commented', '{{chat}} commented on {{items}}', v)
    case 'update':
      return t('bots.items.chat.byChat.updated', '{{chat}} updated {{items}}', v)
    case 'link':
      return act.link.count > 1
        ? t('bots.items.chat.byChat.linkedMany', '{{chat}} linked {{count}} links to {{items}}', {
            ...v,
            count: act.link.count
          })
        : t('bots.items.chat.byChat.linked', '{{chat}} linked {{link}} to {{items}}', {
            ...v,
            link: act.link.name === null ? t('bots.items.chat.aWorker', 'a worker') : LINK
          })
  }
}

/** How a line names another chat: Home Chat, its title, or "Another chat". */
export function chatName(chat: BotItemNoteChat | 'other-agent' | null, t: Translate): string {
  if (chat === 'other-agent') {
    return t('bots.items.chat.anotherAgent', 'Another agent')
  }
  return chat?.home
    ? t('bots.items.homeChat', 'Home Chat')
    : chat?.title || t('bots.items.chat.anotherChat', 'Another chat')
}

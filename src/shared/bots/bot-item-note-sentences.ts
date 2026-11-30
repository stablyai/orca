import type { BotItemNoteChat } from './bot-item-note'
import type { BotAct } from './bot-item-note-acts'
import { botItemStatusName } from './bot-item-status-name'
import type { BotItemNoteLineChat, BotItemNoteLineLink } from './bot-item-note-lines'

export const ITEMS = '\uE000'
const CHAT = '\uE001'
const LINK = '\uE002'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string
export type Around = {
  lead: string
  chat?: BotItemNoteLineChat
  link?: BotItemNoteLineLink
  tail?: string
}

export function around(
  sentence: string,
  chat?: Omit<BotItemNoteLineChat, 'after'>,
  named?: { name: string | null; dispatchId?: string }
): Around {
  const linkName = named?.name ?? undefined
  const [head = '', rest = ''] = sentence.split(ITEMS)
  const tail = (chat ? rest.replace(CHAT, chat.name) : rest).replace(LINK, linkName ?? '')
  const [lead = '', after] = head.split(CHAT)
  const byChat = chat && after !== undefined
  const [before = '', afterLink] = (byChat ? after : lead).split(LINK)
  return {
    lead: (byChat ? lead.replace(LINK, linkName ?? '') : before).trim(),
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

function botSentence({ added, ...act }: { added: boolean } & BotAct, t: Translate): Around {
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
    case 'unlink':
      return around(
        act.link.count > 1
          ? t('bots.items.chat.unlinkedMany', 'Removed {{count}} links from {{items}}', {
              items: ITEMS,
              count: act.link.count
            })
          : t('bots.items.chat.unlinked', 'Removed {{link}} from {{items}}', {
              items: ITEMS,
              link: act.link.name ?? t('bots.items.chat.aLink', 'a link')
            }),
        undefined,
        act.link
      )
  }
}

function chatSentence(act: BotAct, chat: string, t: Translate): string {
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
    case 'unlink':
      return act.link.count > 1
        ? t(
            'bots.items.chat.byChat.unlinkedMany',
            '{{chat}} removed {{count}} links from {{items}}',
            {
              ...v,
              count: act.link.count
            }
          )
        : t('bots.items.chat.byChat.unlinked', '{{chat}} removed {{link}} from {{items}}', {
            ...v,
            link: act.link.name ?? t('bots.items.chat.aLink', 'a link')
          })
  }
}

function chatName(chat: BotItemNoteChat | 'other-agent' | null, t: Translate): string {
  if (chat === 'other-agent') {
    return t('bots.items.chat.anotherAgent', 'Another agent')
  }
  return chat?.home
    ? t('bots.items.homeChat', 'Home Chat')
    : chat?.title || t('bots.items.chat.anotherChat', 'Another chat')
}

function actKey({ added, ...act }: { added: boolean } & BotAct): string {
  const to =
    act.act === 'move'
      ? act.to
      : act.act === 'link' || act.act === 'unlink'
        ? JSON.stringify(act.link)
        : ''
  return `${added}|${act.act}|${to}`
}

export function botItemNoteSentence(
  act: { added: boolean } & BotAct,
  t: Translate,
  by?: BotItemNoteChat | 'other-agent' | null
): Around {
  if (by === undefined) {
    return botSentence(act, t)
  }
  const name = chatName(by, t)
  const link = act.act === 'link' ? act.link : undefined
  return by && by !== 'other-agent'
    ? around(
        chatSentence(act, CHAT, t),
        { chatId: by.chatId, name, ...(by.home ? { home: true as const } : {}) },
        link
      )
    : around(chatSentence(act, name, t), undefined, link)
}

export function botItemNoteActKey(act: { added: boolean } & BotAct): string {
  return actKey(act)
}

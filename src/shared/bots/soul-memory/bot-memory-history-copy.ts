// How Settings › Memory › History words one change, on the desktop and the phone.
import { botMemoryLineFact } from '../../bot-memory-line-fact'
import type { BotMemoryLine } from '../../bot-memory-lines'
import type { BotChatTranslate } from '../chat-tree/bot-chat-tree'
import type { BotChangedRow } from '../wishes/bot-wish-text-change'
import type { BotMemoryHistoryView } from './bot-memory-history'

/** The row's mark: what kind of change it was. */
export type BotMemoryHistoryKind = 'tidy-up' | 'undo' | 'edit' | 'forget' | 'add'

/** The line without its bullet, for the opened change. */
export function botMemoryHistoryLine({ line }: BotMemoryLine): string {
  return line.replace(/^\s*[-*]\s+/, '').trim()
}

/** The opened change, line by line; the soul's as they stand there, its list marks too. */
export function botMemoryHistoryRows(
  { removed, added }: BotMemoryHistoryView['change'],
  soul: boolean
): BotChangedRow[] {
  const row = (kind: 'old' | 'new') => (entry: BotMemoryLine) => ({
    kind,
    parts: [{ text: soul ? entry.line : botMemoryHistoryLine(entry) }]
  })
  return [...removed.map(row('old')), ...added.map(row('new'))]
}

export function botMemoryHistoryKind({ by, change }: BotMemoryHistoryView): BotMemoryHistoryKind {
  if (by.kind === 'tidy-up') {
    return 'tidy-up'
  }
  if (by.kind === 'undo' || by.kind === 'kept') {
    return 'undo'
  }
  if (change.added.length > 0 && change.removed.length > 0) {
    return 'edit'
  }
  return change.removed.length > 0 ? 'forget' : 'add'
}

/** What changed, in a few words. */
export function botMemoryHistorySummary(
  t: BotChatTranslate,
  { by, change, title }: BotMemoryHistoryView
): string {
  if (title) {
    return title
  }
  const { added, removed } = change
  // One row for the whole night, so it says so rather than naming one change.
  if (by.kind === 'tidy-up') {
    return t('settings.bots.memoryHistory.tidied', 'Tidied {{count}} lines', {
      count: added.length + removed.length,
      defaultValue_one: 'Tidied {{count}} line'
    })
  }
  if (by.kind === 'kept') {
    return added.length === 1
      ? t('settings.bots.memoryHistory.keptOne', 'Kept a line another chat wrote over')
      : t('settings.bots.memoryHistory.keptMany', 'Kept {{count}} lines other chats wrote over', {
          count: added.length
        })
  }
  if (added.length === 1 && removed.length <= 1) {
    const fact = botMemoryLineFact(added[0].line).text
    return removed.length === 0
      ? t('settings.bots.memoryHistory.added', 'Added: {{fact}}', { fact })
      : t('settings.bots.memoryHistory.edited', 'Edited: {{fact}}', { fact })
  }
  if (added.length === 0 && removed.length === 1) {
    return t('settings.bots.memoryHistory.forgot', 'Forgot: {{fact}}', {
      fact: botMemoryLineFact(removed[0].line).text
    })
  }
  if (removed.length === 0) {
    return t('settings.bots.memoryHistory.addedMany', 'Added {{count}} lines', {
      count: added.length
    })
  }
  return added.length === 0
    ? t('settings.bots.memoryHistory.forgotMany', 'Forgot {{count}} lines', {
        count: removed.length
      })
    : t('settings.bots.memoryHistory.changedMany', 'Changed {{count}} lines', {
        count: added.length + removed.length
      })
}

/** Who made it, and whether it can be undone. */
export function botMemoryHistoryAuthor(t: BotChatTranslate, row: BotMemoryHistoryView): string {
  const author = authorOf(t, row)
  return row.undoable || row.title !== undefined
    ? author
    : t('settings.bots.memoryHistory.secret', '{{author}} · Can’t be undone: it held a secret', {
        author
      })
}

function authorOf(t: BotChatTranslate, { by, chat }: BotMemoryHistoryView): string {
  const named = chat
    ? t('settings.bots.memoryHistory.chat', 'Chat “{{title}}”', { title: chat })
    : t('settings.bots.memoryHistory.aChat', 'A chat')
  switch (by.kind) {
    case 'chat':
      return by.source
        ? t('settings.bots.memoryHistory.chatFrom', '{{chat}} · from {{source}}', {
            chat: named,
            source: by.source
          })
        : named
    case 'kept':
      return t('settings.bots.memoryHistory.kept', 'Orca · {{chat}} wrote over it', {
        chat: named
      })
    case 'owner':
      if (by.approved) {
        return t(
          'settings.bots.memoryHistory.approved',
          'Approved by {{name}}, asked for by {{asker}}',
          {
            name: by.approved.by ?? t('settings.bots.memoryHistory.theOwner', 'the owner'),
            asker: by.approved.askedBy ?? t('settings.bots.memoryHistory.somebody', 'somebody')
          }
        )
      }
      if (by.name) {
        return by.name
      }
      return by.via === 'cli'
        ? t('settings.bots.memoryHistory.cli', 'From the Orca CLI')
        : t('settings.bots.memoryHistory.owner', 'You, in Settings')
    case 'bot':
      return t('settings.bots.memoryHistory.bot', 'Forget, from {{chat}}', { chat: named })
    case 'undo':
      return t('settings.bots.memoryHistory.undo', 'Undo')
    case 'tidy-up':
      return t(
        'settings.bots.memoryHistory.tidyUp',
        'Tidy-up · Undo puts back all of its MEMORY.md changes'
      )
  }
}

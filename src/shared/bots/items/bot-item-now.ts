// The last line of an In progress item's Activity, as its computer decided it (main's bot-item-now.ts).
import type { BotChatTranslate as Translate } from '../chat-tree/bot-chat-tree'
import type { BotItemNow } from './bot-items'

export function botItemNowText({ kind, pr: ref = '' }: BotItemNow, t: Translate): string {
  switch (kind) {
    case 'checks':
      return t('bots.items.now.checksRunning', 'Waiting for checks on {{ref}}', { ref })
    case 'checks-failed':
      return t('bots.items.now.checksFailed', 'Checks failed on {{ref}}', { ref })
    case 'not-merged':
      return t('bots.items.now.notMerged', "{{ref}} isn't merged yet", { ref })
    case 'nothing':
      return t('bots.items.now.nothing', 'Nothing running')
  }
}

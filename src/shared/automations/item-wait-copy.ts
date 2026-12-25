// How an item's Activity words its linked automations: "set wait <name>" when linked, and one line when
// each ends. Every client fills `name` its own way (bold on desktop), so it is a slot here.
import type { CopyTranslate } from '../i18n/english-translate'
import { eventWhat, lowerFirst, type SayAutomationRun } from './automation-run-row-words'
import type { ItemWaitEnded } from './item-wait-events'

/** "set wait {{name}}", after its actor. */
export function itemWaitSetText(name: string, t: CopyTranslate): string {
  return t('bots.items.activity.setWait', 'set wait {{name}}', { name })
}

/** "Wait {{name}} woke when CI finished", "… woke at its deadline", "… was cancelled". */
export function itemWaitEndedText(
  ended: ItemWaitEnded,
  name: string,
  t: CopyTranslate,
  say: SayAutomationRun
): string {
  const { ending } = ended
  switch (ending.kind) {
    case 'event':
      return ending.event
        ? t('bots.items.activity.waitWokeOn', 'Wait {{name}} woke when {{event}}', {
            name,
            event: lowerFirst(eventWhat(ending.event, say))
          })
        : t('bots.items.activity.waitWoke', 'Wait {{name}} woke', { name })
    case 'deadline':
      return t('bots.items.activity.waitWokeAtDeadline', 'Wait {{name}} woke at its deadline', {
        name
      })
    case 'expired':
      return t('bots.items.activity.waitExpired', 'Wait {{name}} expired without waking', { name })
    case 'cancelled':
      return t('bots.items.activity.waitCancelled', 'Wait {{name}} was cancelled', { name })
  }
}

// What a Waiting item's cards and CLI confirmation say about waking the bot. The wake line comes
// only from Orca's own active PR watches, enabled linked automations, usage-limit wait, and the
// one-time 3-day check-back history — never from the note or a structured waitingOn/role.
import { automationWaitLabel } from '../../automations/automation-wait-label'
import type { CopyTranslate } from '../../i18n/english-translate'
import type { BotItem, BotItemWaitWake } from './bot-items'

type BotItemWaitFields = Pick<NonNullable<BotItem['wait']>, 'on' | 'role'>

/** The structured "Doing / Waiting on" line, or null when the wait has neither field. */
export function botItemWaitStructuredLine(
  wait: BotItemWaitFields | null | undefined,
  t: CopyTranslate
): string | null {
  if (!wait?.on && !wait?.role) {
    return null
  }
  const on = wait.on ? `${wait.on.type}${wait.on.ref ? ` ${wait.on.ref}` : ''}` : '—'
  return t('bots.items.wait.structured', 'Doing: {{role}} · Waiting on: {{on}} · Needs you: no', {
    role: wait.role || '—',
    on
  })
}

function prWatchNumber(subject: string): string | null {
  const match = /^[\w.-]+\/[\w.-]+#([1-9]\d*)$/.exec(subject.trim())
  return match ? match[1]! : null
}

/** Localized labels for active PR watches and active linked automations. */
export function botItemWaitActiveWakeTexts(
  item: Pick<BotItem, 'links' | 'wait'>,
  t: CopyTranslate
): string[] {
  const wake = item.wait?.wake
  if (!wake) {
    return []
  }
  const texts: string[] = []
  const numbers = wake.watches
    .map(prWatchNumber)
    .filter((number): number is string => number !== null)
  if (numbers.length === 1) {
    texts.push(t('bots.items.link.watchingPr', 'Watching PR #{{number}}', { number: numbers[0] }))
  } else if (numbers.length > 1) {
    texts.push(
      t('bots.items.wait.watchingPrs', 'Watching PRs {{refs}}', {
        refs: numbers.map((number) => `#${number}`).join(', ')
      })
    )
  } else if (wake.watches.length > 0) {
    texts.push(
      t('bots.items.wait.watching', 'Watching {{refs}}', { refs: wake.watches.join(', ') })
    )
  }
  const activeIds = new Set(wake.automations)
  for (const link of item.links) {
    if (link.kind !== 'automation' || !link.active || !activeIds.has(link.ref)) {
      continue
    }
    texts.push(
      link.name
        ? automationWaitLabel({ name: link.name, on: link.on }, t)
        : t('bots.items.link.automation', 'Automation')
    )
  }
  return [...new Set(texts)]
}

/** PR-watch labels only, for a hover card whose heading already names an active automation. */
export function botItemWaitPrWatchTexts(
  wake: BotItemWaitWake | undefined,
  t: CopyTranslate
): string[] {
  if (!wake || wake.watches.length === 0) {
    return []
  }
  return botItemWaitActiveWakeTexts(
    { links: [], wait: { text: '', at: 0, wake: { watches: wake.watches, automations: [] } } },
    t
  )
}

/** One short line telling the owner what will wake the bot, or null from an older host. */
export function botItemWaitWakeLine(
  item: Pick<BotItem, 'links' | 'wait'>,
  t: CopyTranslate
): string | null {
  const wake = item.wait?.wake
  if (!wake) {
    return null
  }
  const active = botItemWaitActiveWakeTexts(item, t)
  if (active.length > 0) {
    return active.join(' · ')
  }
  if (wake.usageLimit) {
    return t('bots.items.wait.usageLimit', 'Auto-continues when the usage limit resets')
  }
  if (wake.checkBack) {
    return 'firedAt' in wake.checkBack
      ? t('bots.items.wait.checkedBack', 'Checked back once · No active watch')
      : t('bots.items.wait.noteOnly', 'Note only · One check-back after 3 days')
  }
  return t('bots.items.wait.noActiveWatch', 'No active watch')
}

/** The small hint for unscheduled Waiting work, while manual Waiting stays available. */
export function botItemWaitConsiderPlanned(
  item: Pick<BotItem, 'wait'>,
  t: CopyTranslate
): string | null {
  return item.wait?.wake?.considerPlanned
    ? t('bots.items.wait.considerPlanned', 'Consider Planned')
    : null
}

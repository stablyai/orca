// @protected-copy scope=file
// The pages of a received link's review, on the desktop and the phone.
import type { CopyTranslate } from '../../i18n/english-translate'
import type { BotShareFlagSpot } from './bot-share-flag-spots'
import { botShareFlagPage, type BotSharePartPage } from './bot-share-pages'

export type BotShareReviewList =
  | 'skills'
  | 'automations'
  | 'tools'
  | 'accounts'
  | 'memory'
  | 'check'
  | 'leftOut'

export type BotShareReviewPage = { kind: 'list'; list: BotShareReviewList } | BotSharePartPage

export function botShareReviewPageTitle(page: BotShareReviewPage, t: CopyTranslate): string {
  if (page.kind === 'part') {
    return page.title
  }
  const titles: Record<BotShareReviewList, string> = {
    skills: t('bots.share.skills', 'Skills'),
    automations: t('bots.share.automations', 'Automations'),
    tools: t('bots.share.tools', 'Tools'),
    accounts: t('bots.share.review.accounts', 'Accounts to connect'),
    memory: t('bots.share.memory', 'Memory'),
    check: t('bots.share.safetyCheck', 'Safety check'),
    leftOut: t('bots.share.review.leftOut', 'Left out')
  }
  return titles[page.list]
}

/** The review page that shows a flag; a setup-note flag shows in Accounts to connect. */
export function botShareReviewFlagPage(
  spot: BotShareFlagSpot,
  t: CopyTranslate
): BotShareReviewPage | null {
  const page = botShareFlagPage(spot, t)
  if (page?.kind === 'list') {
    return { kind: 'list', list: 'accounts' }
  }
  // A skill's page is the skill, as its row in Skills opens it.
  return page?.part.startsWith('skill:')
    ? { ...page, title: page.part.slice('skill:'.length), showNames: true }
    : page
}

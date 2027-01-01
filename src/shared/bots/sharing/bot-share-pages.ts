// Share bot's pages, on the desktop and the phone.
import type { CopyTranslate } from '../../i18n/english-translate'
import type { BotShareFlagSpot } from './bot-share-flag-spots'

export type BotShareList =
  | 'skills'
  | 'automations'
  | 'tools'
  | 'memory'
  | 'note'
  | 'check'
  | 'notIncluded'

export type BotSharePartPage = {
  kind: 'part'
  part: string
  title: string
  detail?: string
  showNames?: boolean
}

export type BotSharePage = { kind: 'list'; list: BotShareList } | BotSharePartPage

export function botSharePageTitle(page: BotSharePage, t: CopyTranslate): string {
  if (page.kind === 'part') {
    return page.title
  }
  const titles: Record<BotShareList, string> = {
    skills: t('bots.share.skills', 'Skills'),
    automations: t('bots.share.automations', 'Automations'),
    tools: t('bots.share.tools', 'Tools'),
    memory: t('bots.share.memory', 'Memory'),
    note: t('bots.share.setupNote', 'Setup note'),
    check: t('bots.share.safetyCheck', 'Safety check'),
    notIncluded: t('bots.share.notIncluded', 'Not included')
  }
  return titles[page.list]
}

/** The page that shows a flag's text; null when nothing shows it. */
export function botShareFlagPage(spot: BotShareFlagSpot, t: CopyTranslate): BotSharePage | null {
  if (!spot.part) {
    return null
  }
  if (spot.part === 'note') {
    return { kind: 'list', list: 'note' }
  }
  return {
    kind: 'part',
    part: spot.part,
    title: spot.where,
    ...(spot.part.startsWith('memory:')
      ? { detail: t('bots.share.memory', 'Memory') }
      : { showNames: spot.part.startsWith('skill:') })
  }
}

/** The setup note's row value: its first five words. */
export function botShareNoteStart(note: string): string | null {
  const words = note.trim().split(/\s+/).filter(Boolean)
  return words.length === 0 ? null : `${words.slice(0, 5).join(' ')}${words.length > 5 ? '…' : ''}`
}

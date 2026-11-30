// What an item calls an automation linked to it: a PR watch by the PR it watches, any other by its name.
import type { CopyTranslate } from '../i18n/english-translate'

type LabelTrigger = { source: string; subject?: string }

const PR_SUBJECT = /^[\w.-]+\/[\w.-]+#([1-9]\d*)$/

/** The one PR every trigger listens on, when the name is still the watch's default "PR owner/repo#n". */
function watchedPr(name: string, on: readonly LabelTrigger[] | undefined): string | null {
  const subject = on?.[0]?.subject
  // The parser lowercases a subject; the name keeps the case the PR was given in.
  if (!subject || name.toLowerCase() !== `pr ${subject}`.toLowerCase()) {
    return null
  }
  const pr = PR_SUBJECT.exec(subject)
  return pr && on.every((trigger) => trigger.source === 'github' && trigger.subject === subject)
    ? pr[1]
    : null
}

/** "Watching PR #48061" for a PR watch kept at its default name; otherwise the stored name, unchanged. */
export function automationWaitLabel(
  automation: { name: string; on?: readonly LabelTrigger[] },
  t: CopyTranslate
): string {
  const number = watchedPr(automation.name, automation.on)
  return number
    ? t('bots.items.link.watchingPr', 'Watching PR #{{number}}', { number })
    : automation.name
}

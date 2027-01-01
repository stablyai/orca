// What an item calls an automation linked to it: a PR watch by the PR it watches, any other by its name.
import type { CopyTranslate } from '../i18n/english-translate'

/** A trigger as an item keeps it: where it listens, never its filters. */
export type AutomationLabelTrigger = { source: string; event: string; subject?: string }

const PR_SUBJECT = /^[\w.-]+\/[\w.-]+#([1-9]\d*)$/
const LEADING_WAIT_PREFIX = /^wait(?:ing)?\s+(?:for|on)(?:\s*:\s*|\s+[-–—](?:\s+|$)|\s+)/i

/** Drops a redundant leading "Wait for " / "Waiting on " before a "Waiting for {{label}}" wrapper. */
export function stripLeadingWaitPrefix(label: string): string {
  const trimmed = label.trim()
  if (!trimmed) {
    return label
  }
  const stripped = trimmed.replace(LEADING_WAIT_PREFIX, '').trim()
  return stripped || trimmed
}

/** The one PR every trigger listens on, when the name is still the watch's default "PR owner/repo#n". */
function watchedPr(name: string, on: readonly AutomationLabelTrigger[] | undefined): string | null {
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

/** Where the label stands: a header chip on its own, or after "Wait" in an Activity line. */
type AutomationLabelForm = 'chip' | 'activity'

/** A PR watch kept at its default name reads "Watching PR #48061" as a chip and "on PR #48061" in
 *  Activity ("Wait on PR #48061 woke …"); any other keeps its stored name as a chip and strips a
 *  redundant leading "Wait for/on" prefix in Activity. */
export function automationWaitLabel(
  automation: { name: string; on?: readonly AutomationLabelTrigger[] },
  t: CopyTranslate,
  form: AutomationLabelForm = 'chip'
): string {
  const number = watchedPr(automation.name, automation.on)
  if (!number) {
    return form === 'activity' ? stripLeadingWaitPrefix(automation.name) : automation.name
  }
  return form === 'chip'
    ? t('bots.items.link.watchingPr', 'Watching PR #{{number}}', { number })
    : t('bots.items.activity.onPr', 'on PR #{{number}}', { number })
}

/** A linked automation's chip label on desktop and phone alike; "Automation" when it has no name. */
export function itemAutomationRowLabel(
  row: { name: string | null; on?: readonly AutomationLabelTrigger[] },
  t: CopyTranslate
): string {
  return row.name
    ? automationWaitLabel({ name: row.name, on: row.on }, t)
    : t('bots.items.link.automation', 'Automation')
}

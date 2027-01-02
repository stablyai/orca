import { BOT_NAME_MAX_LENGTH } from '../../bot-types'
import { foldSearchText } from '../../locale-lowercase-index'
import { botFolderName } from '../folders/bot-folder-name'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import {
  BOT_CONNECTOR_NAMES,
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  type BotTemplate,
  type BotTemplateCategory,
  type BotTemplateSchedule,
  type BotTemplateSkill
} from './bot-templates'

/** What each of our skills teaches, as the template pages list it. */
export const BOT_TEMPLATE_SKILL_LINES: Record<BotTemplateSkill, string> = {
  'pr-review-checklist':
    'Read a diff for behaviour changes, missing tests and risky edits; cite each finding.',
  'bug-reproduction': 'Write down the exact steps that show the bug before looking for its cause.',
  'ci-failure-triage':
    'Tell a flaky check from a real failure or broken infrastructure, and find the commit that started it.',
  'release-readiness': 'What blocks a release and how to list it: checks, reviews, open blockers.',
  'release-notes-style':
    'Notes for users: new, fixed, changed; leave out refactors and code names.',
  'dependency-upgrade':
    'Upgrade one group at a time, read the changelog, run the tests, one pull request each.',
  'security-checklist':
    'Secrets, injection, auth checks and unsafe defaults to look for in a change.',
  'issue-triage': 'Label, find duplicates, ask for missing repro details in one comment.',
  'feedback-themes':
    'Group feedback into themes with counts and short quotes; link existing issues.',
  'status-brief': 'Changed, blocked, needs a decision: a brief in under ten lines.',
  'spec-format': 'A one-page spec: problem, decision, scope, open questions.',
  'incident-timeline': 'Keep a timestamped timeline, then draft a blameless write-up.',
  'workspace-hygiene':
    'When a workspace is done or abandoned, and what to check before removing it.',
  'agent-status': 'Tell a moving agent from a stuck, looping or quiet one, by its own pace.',
  'claim-verification':
    'Check each claim against the spec with evidence: pass, block or can’t tell.',
  'research-brief': 'A one-page brief: checked facts apart from claims, what’s missing, sources.',
  'change-watch': 'Save a baseline, then report only changes a customer would notice.',
  'fact-check': 'Check claims, numbers, commands and links in a draft; never publish it.',
  'decision-log': 'Log each decision with options, reasons and expectations; review it later.',
  'run-discipline': 'Say done or blocked, never reuse old data, act once on an approved list.'
}

/** A template event's name split into its trigger and what it does ("…: review it and post here"). */
export function botTemplateEventParts(name: string): { trigger: string; action: string | null } {
  const at = name.indexOf(': ')
  if (at === -1) {
    return { trigger: name, action: null }
  }
  const action = name.slice(at + 2)
  return { trigger: name.slice(0, at), action: action[0]?.toUpperCase() + action.slice(1) }
}

export type BotTemplateMatch = {
  showConnectors?: boolean
  schedule?: BotTemplateSchedule
}

/** Include the matching schedule or apps so the list can explain otherwise hidden matches. */
export function botTemplateMatch(
  template: BotTemplate,
  query: string,
  categoryLabel: (category: BotTemplateCategory) => string,
  // Why: translated pages still find a template by the words they show, and by its English.
  shownText: (english: string) => string = (english) => english
): BotTemplateMatch | null {
  const words = foldSearchText(query.trim()).split(/\s+/).filter(Boolean)
  if (words.length === 0) {
    return {}
  }
  const apps = template.connectors.map((kind) => foldSearchText(BOT_CONNECTOR_NAMES[kind]))
  const text = foldSearchText(
    [
      template.name,
      template.line,
      shownText(template.name),
      shownText(template.line),
      categoryLabel(template.category),
      ...apps,
      ...template.skills
    ].join(' ')
  )
  const showConnectors = words.some(
    (word) => word.length >= 3 && apps.some((app) => app.includes(word))
  )
  const remaining = words.filter((word) => !text.includes(word))
  if (!remaining.length) {
    return { showConnectors }
  }
  const schedule = template.schedules.find(({ when, what }) => {
    const timing = foldSearchText([when, what, shownText(when), shownText(what)].join(' '))
    return remaining.every((word) => timing.includes(word))
  })
  return schedule ? { schedule, showConnectors } : null
}

export function botTemplateMatches(...args: Parameters<typeof botTemplateMatch>): boolean {
  return botTemplateMatch(...args) !== null
}

export type BotTemplateGroup = { category: BotTemplateCategory; templates: BotTemplate[] }

/** The catalog in its category order, each category with the templates the search kept. */
export function botTemplateGroups(matches: (template: BotTemplate) => boolean): BotTemplateGroup[] {
  return BOT_TEMPLATE_CATEGORIES.map((category) => ({
    category,
    templates: BOT_TEMPLATES.filter(
      (template) => template.category === category && matches(template)
    )
  })).filter((group) => group.templates.length > 0)
}

/** The template's name, or "Name 2", "Name 3"… when a bot already has it. */
export function freeBotName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((entry) => entry.trim().toLowerCase()))
  if (!used.has(name.toLowerCase())) {
    return name
  }
  for (let index = 2; ; index++) {
    // Kept within the name limit, so a long name still makes a bot.
    const candidate = `${sliceAtCodeUnitLimit(name, BOT_NAME_MAX_LENGTH - ` ${index}`.length)} ${index}`
    if (!used.has(candidate.toLowerCase())) {
      return candidate
    }
  }
}

/** The folder for a new bot. A template's bot still under the name the template proposed (`shownName`,
 *  in the client's language, numbered as freeBotName numbers it) is filed under the template's English
 *  name, so a translated name doesn't leave it in `bot`; any other name files under itself. */
export function templateBotFolderName(
  botName: string,
  template: Pick<BotTemplate, 'name'> | null,
  shownName: string | undefined
): string {
  const numbering =
    shownName && botName.startsWith(shownName) ? botName.slice(shownName.length) : null
  return botFolderName(
    template && numbering !== null && /^( \d+)?$/.test(numbering)
      ? template.name + numbering
      : botName
  )
}

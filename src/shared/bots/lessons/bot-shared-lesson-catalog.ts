import {
  BOT_SHARED_LESSON_LIMITS,
  compareSharedLessons,
  type BotSharedLessonCatalogEntry
} from './bot-shared-lesson'

function singleLine(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Compact, bounded index of owner-approved shared lessons for one bot.
 * Returns null when the bot has zero approved lessons (zero prompt overhead).
 * Never includes full lesson bodies; bots read bodies on demand via `<cli> bot lessons get <id>`.
 */
export function formatBotSharedLessonsCatalog(
  entries: readonly BotSharedLessonCatalogEntry[],
  cli = 'orca',
  cap = BOT_SHARED_LESSON_LIMITS.catalogInlineCap
): string | null {
  if (entries.length === 0) {
    return null
  }
  const ordered = [...entries].sort(compareSharedLessons)
  const shown = ordered.slice(0, cap)
  const omitted = ordered.length - shown.length
  const rows = shown.map(
    (entry) =>
      `- \`${entry.id}\` — ${singleLine(entry.title)} (when: ${singleLine(entry.whenToUse)})`
  )
  const overflow =
    omitted > 0
      ? [
          `- ...and ${omitted} more approved ${omitted === 1 ? 'lesson' : 'lessons'}. Run \`${cli} bot lessons list\` to see all.`
        ]
      : []
  return [
    '## Shared lessons',
    `Read a lesson only when your current work matches its "when" note: \`${cli} bot lessons get <id>\`. Propose a generalized reusable lesson for other bots with \`${cli} bot lessons propose\` (requires owner approval).`,
    ...rows,
    ...overflow
  ].join('\n')
}

/** Revision string that changes whenever any visible lesson is added, removed, or edited (including body-only edits). */
export function botSharedLessonsCatalogRevision(
  entries: readonly BotSharedLessonCatalogEntry[],
  cli = 'orca'
): string | null {
  if (entries.length === 0) {
    return null
  }
  const ordered = [...entries].sort(compareSharedLessons)
  return `${cli}\n${ordered.map((entry) => `${entry.id}:${entry.updatedAt}:${entry.title}:${entry.whenToUse}`).join('\n')}`
}

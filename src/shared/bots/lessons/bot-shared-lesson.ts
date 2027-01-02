export const BOT_SHARED_LESSON_STATUSES = ['pending', 'approved', 'declined', 'withdrawn'] as const

export type BotSharedLessonStatus = (typeof BOT_SHARED_LESSON_STATUSES)[number]

export const BOT_SHARED_LESSON_METHOD_NAMES = [
  'bots.lessons.propose',
  'bots.lessons.list',
  'bots.lessons.get',
  'bots.lessons.approve',
  'bots.lessons.decline',
  'bots.lessons.update',
  'bots.lessons.withdraw'
] as const

export const BOT_SHARED_LESSON_LIMITS = {
  title: 160,
  whenToUse: 400,
  body: 8_000,
  sourceTask: 240,
  sourceItemId: 64,
  maxLessons: 500,
  maxTerminalLessons: 500,
  catalogInlineCap: 25
} as const

type BotSharedLessonProvenance = {
  sourceBotId: string
  sourceBotName?: string
  learnedAt: string
  sourceTask?: string
  sourceItemId?: string | number
}

export type BotSharedLesson = {
  id: string
  title: string
  body: string
  whenToUse: string
  status: BotSharedLessonStatus
  targetBotIds: string[]
  provenance: BotSharedLessonProvenance
  createdAt: string
  updatedAt: string
  approvedAt?: string
  declinedAt?: string
  withdrawnAt?: string
}

export type BotSharedLessonCatalogEntry = Pick<
  BotSharedLesson,
  'id' | 'title' | 'whenToUse' | 'updatedAt'
>

export function isBotSharedLessonStatus(value: string): value is BotSharedLessonStatus {
  return (
    value === 'pending' || value === 'approved' || value === 'declined' || value === 'withdrawn'
  )
}

export function isActiveSharedLessonStatus(status: BotSharedLessonStatus): boolean {
  return status === 'pending' || status === 'approved'
}

export function dedupeBotIds(botIds: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of botIds) {
    const trimmed = raw.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
}

export function compareSharedLessons(
  left: Pick<BotSharedLesson, 'id' | 'updatedAt'>,
  right: Pick<BotSharedLesson, 'id' | 'updatedAt'>
): number {
  if (left.updatedAt !== right.updatedAt) {
    return left.updatedAt > right.updatedAt ? -1 : 1
  }
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

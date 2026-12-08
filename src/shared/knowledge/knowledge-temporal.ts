export const KNOWLEDGE_TIME_FIELDS = ['occurred_at', 'recorded_at', 'updated_at', 'due_at'] as const
export type KnowledgeTimeField = (typeof KNOWLEDGE_TIME_FIELDS)[number]
export type KnowledgeTimeFilter = {
  timeField?: KnowledgeTimeField
  since?: string
  until?: string
}
const DAY_MS = 86_400_000

export function knowledgeDateInterval(value: string) {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2}))?$/.exec(
      value
    )
  const civil = match ? new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`) : null
  const start = Date.parse(value)
  if (
    !match ||
    !civil ||
    !Number.isFinite(start) ||
    civil.getUTCFullYear() !== Number(match[1]) ||
    civil.getUTCMonth() + 1 !== Number(match[2]) ||
    civil.getUTCDate() !== Number(match[3]) ||
    Number(match[4] ?? 0) > 23 ||
    Number(match[5] ?? 0) > 59 ||
    Number(match[6] ?? 0) > 59
  ) {
    throw new Error(
      'Knowledge dates require a real YYYY-MM-DD or ISO timestamp with an explicit timezone'
    )
  }
  return { start, end: start + (value.length === 10 ? DAY_MS - 1 : 0) }
}

export function knowledgeTimeBounds(input: KnowledgeTimeFilter) {
  const start = input.since === undefined ? null : knowledgeDateInterval(input.since).start
  const end = input.until === undefined ? null : knowledgeDateInterval(input.until).end
  if (start !== null && end !== null && start > end) {
    throw new Error('Knowledge since must not follow until')
  }
  return { start, end }
}

export function knowledgeCalendarDay(value: string, timezone = 'UTC'): string {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
  const interval = knowledgeDateInterval(value)
  if (value.length === 10) {
    return value
  }
  const parts = format.formatToParts(interval.start)
  return ['year', 'month', 'day']
    .map((key) => parts.find((part) => part.type === key)!.value)
    .join('-')
}

export function shiftKnowledgeDay(value: string, days: number): string {
  return new Date(knowledgeDateInterval(value).start + days * DAY_MS).toISOString().slice(0, 10)
}

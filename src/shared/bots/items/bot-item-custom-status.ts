import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const STATUS_COLORS = ['blue', 'green', 'orange', 'gray'] as const
// Missing on existing definitions and backups. Their original marker is a dot.
export const STATUS_ICONS = ['dot', 'star', 'flag', 'bookmark', 'diamond', 'lightbulb'] as const
const reserved = new Set([
  'planned',
  'working',
  'in-progress',
  'waiting',
  'needs-you',
  'done',
  'canceled',
  'cancelled',
  'closed',
  'open',
  'stale',
  'snoozed',
  'all'
])
export function statusSlug(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-')
    .replace(/^-|-$/g, '')
}

export const CustomStatusKey = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(64)
    .refine((key) => key === statusSlug(key) && !reserved.has(key))
)
export const CustomStatuses = lazyZodSchema(() =>
  z
    .array(
      z.object({
        key: CustomStatusKey,
        name: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .refine(
            (name) =>
              !/[\p{Cc}\p{Cf}]/u.test(name) && CustomStatusKey.safeParse(statusSlug(name)).success
          ),
        color: z.enum(STATUS_COLORS),
        icon: z.enum(STATUS_ICONS).optional(),
        archived: z.boolean().optional()
      })
    )
    .max(24)
    .refine(
      (rows) =>
        new Set(rows.map((row) => row.key)).size === rows.length &&
        new Set(rows.map((row) => statusSlug(row.name))).size === rows.length &&
        rows.every(
          (row) => !rows.some((other) => other !== row && other.key === statusSlug(row.name))
        )
    )
)
export type CustomStatus = z.infer<typeof CustomStatuses>[number]

// Only the saved catalog travels in a backup. A different bot may use the same keys.
export function readStatusBackup(botId: string, text: string): CustomStatus[] | null {
  if (!text || text.length > 32768) {
    return null
  }
  try {
    const backup = z
      .strictObject({ botId: z.literal(botId), itemStatuses: CustomStatuses })
      .parse(JSON.parse(text))
    return backup.itemStatuses.length ? backup.itemStatuses : null
  } catch {
    return null
  }
}

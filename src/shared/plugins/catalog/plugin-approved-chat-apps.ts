import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isQualifiedPluginKey } from '../manifest/plugin-manifest'
import { pluginAdvisoryUrlSchema } from './plugin-kill-list'

const ENTRY_LIMIT = 4_096

const entrySchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
    /** For people who read the list; the hash decides. */
    version: z.string().min(1).max(128),
    contentHash: z.string().regex(/^[0-9a-f]{64}$/, 'must be a lowercase SHA-256 hex digest'),
    withdrawn: z
      .object({
        reason: z.string().min(1).max(1_024),
        advisoryUrl: pluginAdvisoryUrlSchema.optional().catch(undefined)
      })
      .optional()
      // A withdrawal this Orca cannot read is still one.
      .catch({ reason: 'Orca took back its approval of this version.' })
  })
)

/** The versions of chat app plugins that Orca has checked. An entry stays for good: a version is
 *  taken back by `withdrawn`, never by leaving it out. */
export const approvedChatAppsSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    generatedAt: z.string().datetime({ offset: true }),
    // Why per entry: one entry this Orca cannot read must not discard the others.
    plugins: z
      .array(entrySchema.optional().catch(undefined))
      .max(ENTRY_LIMIT)
      .transform((entries) => entries.filter((entry) => entry !== undefined))
  })
)

export type ApprovedChatAppEntry = z.infer<typeof entrySchema>
export type ApprovedChatApps = z.infer<typeof approvedChatAppsSchema>

export function findApprovedChatApp(
  list: ApprovedChatApps,
  pluginKey: string,
  contentHash: string
): ApprovedChatAppEntry | null {
  const entries = list.plugins.filter(
    (entry) => entry.pluginKey === pluginKey && entry.contentHash === contentHash
  )
  return entries.find(({ withdrawn }) => withdrawn) ?? entries[0] ?? null
}

/** `fetched`, and what only `current` has: an entry that is missing is a mistake in the list, and
 *  must not stop a plugin somebody uses. */
export function mergeApprovedChatApps(
  current: ApprovedChatApps,
  fetched: ApprovedChatApps
): ApprovedChatApps {
  const missing = current.plugins.filter(
    ({ pluginKey, contentHash }) => !findApprovedChatApp(fetched, pluginKey, contentHash)
  )
  return { ...fetched, plugins: [...fetched.plugins, ...missing].slice(0, ENTRY_LIMIT) }
}

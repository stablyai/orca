import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isQualifiedPluginKey } from '../manifest/plugin-manifest'
import { pluginAdvisoryUrlSchema } from './plugin-kill-list'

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

/** `fetched`, with what it lacks from `current`. An entry that is missing is a mistake in the list and
 *  must not stop a plugin somebody uses; a version taken back stays so, also when it says nothing. */
export function mergeApprovedChatApps(
  current: ApprovedChatApps,
  fetched: ApprovedChatApps
): ApprovedChatApps {
  const byFiles = new Map<string, ApprovedChatAppEntry>()
  for (const entry of [...current.plugins, ...fetched.plugins]) {
    const key = `${entry.pluginKey} ${entry.contentHash}`
    const withdrawn = entry.withdrawn ?? byFiles.get(key)?.withdrawn
    byFiles.set(key, withdrawn ? { ...entry, withdrawn } : entry)
  }
  return { ...fetched, plugins: [...byFiles.values()] }
}

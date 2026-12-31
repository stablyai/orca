import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isQualifiedPluginKey } from '../manifest/plugin-manifest'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { pluginAdvisoryUrlSchema } from './plugin-kill-list'

const entrySchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
    /** For people who read the list; the hash decides, so nothing here may cost an entry. */
    version: z.string().catch('unknown'),
    contentHash: z.string().regex(/^[0-9a-f]{64}$/, 'must be a lowercase SHA-256 hex digest'),
    withdrawn: z
      .object({
        reason: z
          .string()
          .min(1)
          .transform((text) => sliceAtCodeUnitLimit(text, 1_024)),
        advisoryUrl: pluginAdvisoryUrlSchema.optional().catch(undefined)
      })
      .optional()
  })
)

/** The versions of chat app plugins that Orca has checked. An entry stays for good: a version is
 *  taken back by `withdrawn`, never by leaving it out. */
export const approvedChatAppsSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    generatedAt: z.string().datetime({ offset: true }),
    // An entry this Orca cannot read, such as with `withdrawn: false`, says nothing: what Orca knew
    // before stays, and the others count.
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

/** Whether `next` takes back files that `current` still allows. */
export function takesFilesBack(current: ApprovedChatApps, next: ApprovedChatApps): boolean {
  return next.plugins.some(
    ({ pluginKey, contentHash, withdrawn }) =>
      withdrawn && findApprovedChatApp(current, pluginKey, contentHash)?.withdrawn === undefined
  )
}

/** `current` with the withdrawals of a list that Orca refuses for its date: a wrong clock or a wrong
 *  date must not keep a version running that was taken back. */
export function withWithdrawalsOf(
  current: ApprovedChatApps,
  refused: ApprovedChatApps
): ApprovedChatApps {
  const plugins = refused.plugins.filter(({ withdrawn }) => withdrawn)
  const { generatedAt } = current
  return plugins.length === 0
    ? current
    : mergeApprovedChatApps(current, { ...refused, generatedAt, plugins })
}

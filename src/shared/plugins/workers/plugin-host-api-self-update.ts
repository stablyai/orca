import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec } from './plugin-host-method-spec'

export const PLUGIN_HOST_API_1_11_SINCE = '1.4.282'

export const pluginUpdateIdSchema = lazyZodSchema(() => z.uuid())
const checkParams = lazyZodSchema(() =>
  z
    .strictObject({
      requireSource: z
        .strictObject({
          origin: z.string().min(1).max(4096),
          refKind: z.literal('version-tag')
        })
        .optional()
    })
    .optional()
)
const sourceTags = lazyZodSchema(() => z.object({ current: z.string(), candidate: z.string() }))
export type PluginSelfUpdateSourceFilter = NonNullable<
  z.output<typeof checkParams>
>['requireSource']
const lastUpdate = lazyZodSchema(() => z.enum(['updated', 'changed', 'cancelled', 'failed']))
export type PluginSelfUpdateLastResult = z.output<typeof lastUpdate>

const updateCheck = lazyZodSchema(() =>
  z.union([
    z.object({ status: z.literal('unsupported') }),
    z.object({ status: z.literal('pinned'), currentVersion: z.string() }),
    z.object({
      status: z.literal('up-to-date'),
      currentVersion: z.string(),
      lastUpdate: lastUpdate.optional()
    }),
    z.object({ status: z.literal('check-failed'), currentVersion: z.string(), lastUpdate }),
    z.object({ status: z.literal('source-mismatch'), currentVersion: z.string() }),
    z.object({ status: z.literal('busy') }),
    z.object({
      status: z.literal('review-required'),
      currentVersion: z.string(),
      version: z.string(),
      sourceTags: sourceTags.optional()
    }),
    z.object({
      status: z.literal('available'),
      currentVersion: z.string(),
      version: z.string(),
      candidateId: pluginUpdateIdSchema,
      sourceTags: sourceTags.optional(),
      lastUpdate: lastUpdate.optional()
    })
  ])
)

const updateRequest = lazyZodSchema(() =>
  z.union([
    z.object({
      status: z.literal('updated'),
      version: z.string(),
      needsReview: z.literal(true).optional()
    }),
    z.object({ status: z.enum(['changed', 'busy', 'review-required']) })
  ])
)

export type PluginSelfUpdateCheck = z.output<typeof updateCheck>
export type PluginSelfUpdateRequest = z.output<typeof updateRequest>

export const PLUGIN_SELF_UPDATE_API = {
  'plugin.checkForUpdate': spec({
    summary:
      "Checks this installed plugin's configured Git source in the current desktop profile. requireSource can restrict the check to an exact configured origin and a proven version-tag install before Git runs. A filtered candidate includes sourceTags, manifest versions and an opaque candidateId. A pending review reports review-required without requesting installation again.",
    since: 11,
    scope: 'plugin-private',
    desktopOnly: true,
    capability: null,
    mutation: false,
    surfaces: ['panel'],
    params: checkParams,
    result: updateCheck
  }),
  'plugin.requestUpdate': spec({
    summary:
      "From a real press in this desktop panel, request the exact candidateId from plugin.checkForUpdate. A candidate can expire. Returns changed if it expired or the candidate or install changed. Updates asking for more access open Orca's review and keep the old version active until approval.",
    since: 11,
    scope: 'plugin-private',
    desktopOnly: true,
    capability: null,
    mutation: true,
    userActivation: true,
    surfaces: ['panel'],
    params: lazyZodSchema(() => z.strictObject({ candidateId: pluginUpdateIdSchema })),
    result: updateRequest
  })
} as const

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec } from './plugin-host-method-spec'

export const PLUGIN_HOST_API_1_11_SINCE = '1.4.282'

export const pluginUpdateIdSchema = lazyZodSchema(() => z.uuid())

const updateCheck = lazyZodSchema(() =>
  z.union([
    z.object({ status: z.literal('unsupported') }),
    z.object({ status: z.literal('pinned'), currentVersion: z.string() }),
    z.object({ status: z.literal('up-to-date'), currentVersion: z.string() }),
    z.object({ status: z.literal('busy') }),
    z.object({
      status: z.literal('available'),
      currentVersion: z.string(),
      version: z.string(),
      candidateId: pluginUpdateIdSchema
    })
  ])
)

const updateRequest = lazyZodSchema(() =>
  z.union([
    z.object({ status: z.literal('updated'), version: z.string() }),
    z.object({ status: z.enum(['changed', 'busy', 'review-required']) })
  ])
)

export type PluginSelfUpdateCheck = z.output<typeof updateCheck>
export type PluginSelfUpdateRequest = z.output<typeof updateRequest>

export const PLUGIN_SELF_UPDATE_API = {
  'plugin.checkForUpdate': spec({
    summary:
      "Checks this installed plugin's configured Git source in the current desktop profile. Only a higher manifest SemVer is offered. An available result includes an opaque candidateId for plugin.requestUpdate. Catalog, development and local-folder plugins are unsupported; commit installs are pinned. Use orca.host.has to detect both methods.",
    since: 11,
    scope: 'plugin-private',
    desktopOnly: true,
    capability: null,
    mutation: false,
    surfaces: ['panel'],
    params: lazyZodSchema(() => z.strictObject({}).optional()),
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

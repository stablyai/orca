import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ALL_SURFACES, spec, WORKER_ONLY } from './plugin-host-method-spec'

export const PLUGIN_SIDEBAR_API = {
  'sidebar.readRight': spec({
    summary:
      "Reads whether the main window's right sidebar is open now. Returns `unavailable` without a desktop window or on a page without a right sidebar.",
    since: 11,
    scope: 'desktop',
    capability: 'workspace:read',
    mutation: false,
    surfaces: ALL_SURFACES,
    params: lazyZodSchema(() => z.strictObject({}).optional()),
    result: lazyZodSchema(() => z.object({ open: z.boolean() }))
  }),
  'sidebar.setRightOpen': spec({
    summary:
      "Opens or closes the main window's right sidebar without selecting a tab or changing a bot's remembered preference. `changed` is false if already in that state. Reports visibility at execution. Navigation can restore another state. After a timeout, read again. Returns `unavailable` without a desktop window or on a page without a right sidebar.",
    since: 11,
    scope: 'desktop',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() => z.strictObject({ open: z.boolean() })),
    result: lazyZodSchema(() => z.object({ open: z.boolean(), changed: z.boolean() }))
  })
}

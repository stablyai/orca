import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** First release with the appearance methods (v1.4.251), the floor for `appearance:write`. */
export const PLUGIN_APPEARANCE_SINCE = '1.4.251'
const revision = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))
const artifact = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(16 * 1024)
)

/** Conditional-update params: the read revision must still be current at apply time. */
export const pluginAppearanceApplyParams = lazyZodSchema(() => {
  const artifactSchema = unwrapLazyZodSchema(artifact)
  return z.strictObject({
    expectedRevision: unwrapLazyZodSchema(revision),
    app: artifactSchema,
    terminal: artifactSchema
  })
})

const appearanceReadParams = lazyZodSchema(() => z.strictObject({}).optional())
const appearanceReadResult = lazyZodSchema(() =>
  z.strictObject({ revision: unwrapLazyZodSchema(revision) })
)
const appearanceApplyResult = lazyZodSchema(() =>
  z.strictObject({
    revision: unwrapLazyZodSchema(revision),
    themeId: z.templateLiteral(['plugin:', z.string()]),
    mode: z.enum(['dark', 'light']),
    delivery: z.literal('published')
  })
)

/** Worker-only appearance methods; spread into the host API table. */
export const PLUGIN_APPEARANCE_API = {
  'appearance.read': spec({
    summary: 'Reads the current desktop appearance revision for a conditional update.',
    since: 4,
    scope: 'desktop',
    capability: 'appearance:write',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: appearanceReadParams,
    result: appearanceReadResult
  }),
  'appearance.apply': spec({
    summary:
      'Publishes owned app/editor and terminal colors and selects them in the desktop. Returns publication, not renderer acknowledgement.',
    since: 4,
    scope: 'desktop',
    capability: 'appearance:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: pluginAppearanceApplyParams,
    result: appearanceApplyResult
  })
}

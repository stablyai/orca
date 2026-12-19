import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginAppThemeRulesSchema } from '../appearance/plugin-app-theme-rules'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** First release with the appearance methods (v1.4.251), the floor for `appearance:write`. */
export const PLUGIN_APPEARANCE_SINCE = '1.4.251'
/** Release floor for host API 1.11 (`appearance.setAppThemeRules`); the next release after 1.4.314. */
export const PLUGIN_APP_THEME_RULES_SINCE = '1.4.315'
const revision = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))
const artifact = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(16 * 1024)
)

/** Conditional-update params: the read revision must still be current at apply time. */
export const pluginAppearanceApplyParams = lazyZodSchema(() =>
  z.strictObject({
    expectedRevision: revision,
    app: artifact,
    terminal: artifact
  })
)

/** Worker-only appearance methods; spread into the host API table. */
export const PLUGIN_APPEARANCE_API = {
  'appearance.setAppThemeRules': spec({
    summary:
      'Replaces this plugin’s automatic app theme rules, active only while their own anchor theme is selected. Pass null to clear the rules.',
    since: 11,
    scope: 'desktop',
    capability: 'appearance:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() =>
      z.strictObject({ configuration: pluginAppThemeRulesSchema.nullable() })
    ),
    result: lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }))
  }),
  'appearance.read': spec({
    summary: 'Reads the current desktop appearance revision for a conditional update.',
    since: 4,
    scope: 'desktop',
    capability: 'appearance:write',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: z.strictObject({}).optional(),
    result: z.strictObject({ revision })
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
    result: z.strictObject({
      revision,
      themeId: z.templateLiteral(['plugin:', z.string()]),
      mode: z.enum(['dark', 'light']),
      delivery: z.literal('published')
    })
  })
}

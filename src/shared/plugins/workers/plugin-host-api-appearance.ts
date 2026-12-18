import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** First release with the appearance methods (v1.4.251), the floor for `appearance:write`. */
export const PLUGIN_APPEARANCE_SINCE = '1.4.251'
const revision = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{64}$/))
const installedThemeId = lazyZodSchema(() =>
  z.templateLiteral(['plugin:', z.string().min(1).max(249)])
)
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
  }),
  'appearance.selectTheme': spec({
    summary:
      'Selects an approved plugin’s installed app theme and its background, plus an optional terminal theme. Switches to the app theme’s light or dark mode. Both IDs use `plugin:<publisher>.<plugin-id>/<theme-id>`; for example, contribution `dusk` in `acme.widgets` is `plugin:acme.widgets/dusk`. Returns selection, not renderer acknowledgement.',
    since: 11,
    scope: 'desktop',
    capability: 'appearance:select',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: lazyZodSchema(() =>
      z.strictObject({
        appThemeId: installedThemeId,
        terminalThemeId: installedThemeId.optional()
      })
    ),
    result: lazyZodSchema(() =>
      z.strictObject({
        revision,
        appThemeId: installedThemeId,
        terminalThemeId: installedThemeId.nullable(),
        mode: z.enum(['dark', 'light']),
        delivery: z.literal('selected')
      })
    )
  })
}

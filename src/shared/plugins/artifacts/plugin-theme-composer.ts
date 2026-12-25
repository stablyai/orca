import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_THEME_COMPOSER_SINCE, pluginFieldDoc } from '../manifest/plugin-schema-field-docs'
import { isPaintableThemeColorValue } from '../../theme/theme-color-value-policy'

const SINCE = PLUGIN_THEME_COMPOSER_SINCE

export const PLUGIN_THEME_COMPOSER_CARET_WIDTH = { min: 1, max: 4, default: 2 } as const

const colorSchema = () =>
  z.string().refine(isPaintableThemeColorValue, 'must be one complete fixed color')

const createCaretFields = () => ({
  style: z
    .enum(['native', 'smooth'])
    .optional()
    .meta(
      pluginFieldDoc(
        '`native` (default) keeps the system caret. `smooth` glides the caret to each new position; the system caret shows instead while text is being composed (IME), while text is selected, and when the system asks to reduce motion.',
        SINCE
      )
    ),
  width: z
    .number()
    .min(PLUGIN_THEME_COMPOSER_CARET_WIDTH.min)
    .max(PLUGIN_THEME_COMPOSER_CARET_WIDTH.max)
    .optional()
    .meta(
      pluginFieldDoc(
        `Width of the \`smooth\` caret in pixels, ${PLUGIN_THEME_COMPOSER_CARET_WIDTH.min} to ${PLUGIN_THEME_COMPOSER_CARET_WIDTH.max}. Defaults to ${PLUGIN_THEME_COMPOSER_CARET_WIDTH.default}. The system caret keeps its own width.`,
        SINCE,
        [2]
      )
    ),
  color: colorSchema()
    .optional()
    .meta(pluginFieldDoc('Caret color. Defaults to the composer text color.', SINCE, ['#ff8fd8']))
})

const createFocusEdgeFields = () => ({
  color: colorSchema()
    .optional()
    .meta(
      pluginFieldDoc(
        "Border color while the composer has focus. Defaults to the theme's `--ring`.",
        SINCE,
        ['#b48cff']
      )
    ),
  glow: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .meta(
      pluginFieldDoc('Strength of a soft halo in that color, 0 to 1. Defaults to 0.', SINCE, [0.4])
    ),
  whileRunning: z
    .enum(['none', 'pulse'])
    .optional()
    .meta(
      pluginFieldDoc(
        '`pulse` shows the edge and makes it breathe while an agent turn runs, focused or not. The breathing stops, and the edge stays, while the window is not focused and when the system asks to reduce motion. Defaults to `none`.',
        SINCE
      )
    )
})

/** `validate:plugin` shape: unknown keys fail authoring. */
export const pluginThemeComposerSchema = lazyZodSchema(() =>
  z
    .strictObject({
      caret: z
        .strictObject(createCaretFields())
        .optional()
        .meta(pluginFieldDoc('The caret in the chat composer.', SINCE)),
      focusEdge: z
        .strictObject(createFocusEdgeFields())
        .optional()
        .meta(
          pluginFieldDoc(
            'Paints the composer edge while it has focus. Omit it to keep the built-in edge.',
            SINCE
          )
        )
    })
    .meta(pluginFieldDoc('How the native chat composer looks while you type.', SINCE))
)

export type PluginThemeComposer = z.infer<typeof pluginThemeComposerSchema>

// Why per-field catch: a value added later falls back to its default instead of dropping the rest.
const tolerantComposerSchema = lazyZodSchema(() => {
  const caret = createCaretFields()
  const focusEdge = createFocusEdgeFields()
  return z.object({
    caret: z
      .object({
        style: caret.style.catch(undefined),
        width: caret.width.catch(undefined),
        color: caret.color.catch(undefined)
      })
      .optional()
      .catch(undefined),
    focusEdge: z
      .object({
        color: focusEdge.color.catch(undefined),
        glow: focusEdge.glow.catch(undefined),
        whileRunning: focusEdge.whileRunning.catch(undefined)
      })
      .optional()
      .catch(undefined)
  })
})

/** Installed themes and the renderer: keeps every readable field; anything else reads as unset. */
export function tolerantPluginThemeComposer(value: unknown): PluginThemeComposer | undefined {
  const parsed = tolerantComposerSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/** Registration field: an unreadable composer block leaves the built-in composer, never drops the theme. */
export const tolerantPluginThemeComposerRegistration = lazyZodSchema(() =>
  tolerantComposerSchema.optional().catch(undefined)
)

import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_MANIFEST_V2_SINCE, pluginFieldDoc } from '../manifest/plugin-schema-field-docs'

// Why VS Code's shape: authors can paste a VS Code theme's `tokenColors` unchanged.
const TOKEN_FONT_STYLE =
  /^(?:(?:italic|bold|underline|strikethrough)(?: (?:italic|bold|underline|strikethrough))*)?$/
const tokenColorScope = lazyZodSchema(() => z.string().min(1).max(512))
const createTokenColorRuleFields = () => ({
  name: z.string().max(256).optional(),
  scope: z.union([tokenColorScope, z.array(tokenColorScope).min(1).max(64)]),
  settings: z.strictObject({
    foreground: z
      .string()
      .regex(/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i, 'must be a hex color')
      .optional(),
    fontStyle: z
      .string()
      .regex(TOKEN_FONT_STYLE, 'must be italic, bold, underline or strikethrough')
      .optional()
  })
})
const tokenColorRuleSchema = lazyZodSchema(() => z.strictObject(createTokenColorRuleFields()))
const MAX_TOKEN_COLOR_RULES = 512

export const pluginThemeTokenColorsSchema = lazyZodSchema(() =>
  z
    .array(tokenColorRuleSchema)
    .max(MAX_TOKEN_COLOR_RULES)
    .meta(
      pluginFieldDoc(
        "Code colors by TextMate scope, in VS Code's `tokenColors` shape.",
        PLUGIN_MANIFEST_V2_SINCE
      )
    )
)

export type PluginThemeTokenColorRule = z.infer<typeof tokenColorRuleSchema>

const tolerantTokenColorRuleSchema = lazyZodSchema(() => {
  const fields = createTokenColorRuleFields()
  return z.object({
    ...fields,
    settings: z.object(fields.settings.shape)
  })
})

/** Runtime keeps the rules it understands, so one malformed or newer rule never drops the theme. */
export function tolerantPluginThemeTokenColors(
  value: unknown
): PluginThemeTokenColorRule[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const ruleSchema = unwrapLazyZodSchema(tolerantTokenColorRuleSchema)
  return value.slice(0, MAX_TOKEN_COLOR_RULES).flatMap((rule) => {
    const parsed = ruleSchema.safeParse(rule)
    return parsed.success
      ? [{ scope: parsed.data.scope, settings: { ...parsed.data.settings } }]
      : []
  })
}

import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { z } from 'zod'
import { pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'
import {
  PLUGIN_MANIFEST_V2_SINCE,
  PLUGIN_THEME_CHAT_OPACITY_SINCE,
  PLUGIN_THEME_VIDEO_BACKGROUND_SINCE,
  pluginFieldDoc,
  pluginPathFieldDoc
} from '../manifest/plugin-schema-field-docs'
import { PLUGIN_THEME_BACKGROUND_RULE_TEXT } from '../images/plugin-image-fields'
import { PLUGIN_THEME_VIDEO_RULE_TEXT } from '../media/plugin-theme-video-rules'
import { parsePluginImageUrl } from '../images/plugin-image-url'

const NEXT = PLUGIN_MANIFEST_V2_SINCE

/** Exported for theme background opacity validation and authoring tools. */
export const MIN_PLUGIN_THEME_CHAT_OPACITY = 0.35
/** Exported for theme background opacity defaults and authoring tools. */
export const DEFAULT_PLUGIN_THEME_CHAT_OPACITY = 0.8

function clampTolerantChatOpacity(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined
  }
  return Math.min(1, Math.max(MIN_PLUGIN_THEME_CHAT_OPACITY, value))
}

const createBackgroundStyleFields = () => ({
  opacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .meta(
      pluginFieldDoc(
        'How strongly the image shows over the theme background, 0 to 1. Defaults to 1.',
        NEXT,
        [0.35]
      )
    ),
  chatOpacity: z
    .number()
    .min(MIN_PLUGIN_THEME_CHAT_OPACITY)
    .max(1)
    .optional()
    .meta(
      pluginFieldDoc(
        `Minimum opacity of the agent chat canvas over the image, ${MIN_PLUGIN_THEME_CHAT_OPACITY} to 1. Defaults to ${DEFAULT_PLUGIN_THEME_CHAT_OPACITY}.`,
        PLUGIN_THEME_CHAT_OPACITY_SINCE,
        [0.45]
      )
    ),
  size: z
    .enum(['cover', 'contain', 'tile'])
    .optional()
    .meta(pluginFieldDoc('How the image fills the window. Defaults to `cover`.', NEXT)),
  position: z
    .enum(['center', 'top', 'bottom', 'left', 'right'])
    .optional()
    .meta(pluginFieldDoc('Which edge the image anchors to. Defaults to `center`.', NEXT))
})

const createBackgroundFields = () => ({
  path: pluginRelativePathSchema.meta(
    pluginPathFieldDoc(`Image file in the plugin. ${PLUGIN_THEME_BACKGROUND_RULE_TEXT}`, NEXT, [
      'images/dusk.webp'
    ])
  ),
  videoPath: pluginRelativePathSchema
    .optional()
    .meta(
      pluginPathFieldDoc(
        `Looping video played over \`path\` while the window is focused and motion is not reduced; only \`path\` shows otherwise, when the video cannot play, and in releases before ${PLUGIN_THEME_VIDEO_BACKGROUND_SINCE}. ${PLUGIN_THEME_VIDEO_RULE_TEXT}`,
        PLUGIN_THEME_VIDEO_BACKGROUND_SINCE,
        ['images/dusk.mp4']
      )
    ),
  ...createBackgroundStyleFields()
})

/** `validate:plugin` shape: unknown keys fail authoring. */
export const pluginThemeBackgroundSchema = lazyZodSchema(() =>
  z
    .strictObject(createBackgroundFields())
    .meta(
      pluginFieldDoc(
        'One image painted under translucent terminals and chats (Background Opacity below 1). Never blurred.',
        NEXT
      )
    )
)

export type PluginThemeBackgroundArtifact = z.infer<typeof pluginThemeBackgroundSchema>

// Why per-field catch: a style value added later falls back to its default instead of dropping the image.
const tolerantBackgroundSchema = lazyZodSchema(() => {
  const styleFields = createBackgroundStyleFields()
  const fields = createBackgroundFields()
  return z.object({
    path: fields.path,
    videoPath: fields.videoPath.catch(undefined),
    opacity: styleFields.opacity.catch(undefined),
    chatOpacity: z.preprocess(clampTolerantChatOpacity, styleFields.chatOpacity).catch(undefined),
    size: styleFields.size.catch(undefined),
    position: styleFields.position.catch(undefined)
  })
})

/** Runtime keeps a theme whose background is malformed or newer; at worst it paints no image. */
export function tolerantPluginThemeBackground(
  value: unknown
): PluginThemeBackgroundArtifact | undefined {
  const parsed = tolerantBackgroundSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

const installedImageUrlSchema = lazyZodSchema(() =>
  z.string().refine((url) => parsePluginImageUrl(url)?.kind === 'installed')
)

/** What main hands the renderer: `orca-plugin-image` URLs main serves only after checking the bytes.
 *  `videoUrl` is optional per field so a bad one leaves the static image. */
const pluginThemeBackgroundRegistrationSchema = lazyZodSchema(() =>
  z.object({
    url: installedImageUrlSchema,
    videoUrl: installedImageUrlSchema.optional().catch(undefined),
    ...createBackgroundStyleFields()
  })
)

/** Registration field: an unreadable background drops the image, never the theme. */
export const tolerantPluginThemeBackgroundRegistration = lazyZodSchema(() =>
  pluginThemeBackgroundRegistrationSchema.optional().catch(undefined)
)

export type PluginThemeBackground = z.infer<typeof pluginThemeBackgroundRegistrationSchema>

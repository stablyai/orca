import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parsePluginImageUrl } from '../images/plugin-image-url'
import { pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'

export const pluginComposerDecorationSchema = lazyZodSchema(() =>
  z
    .strictObject({
      path: pluginRelativePathSchema.optional(),
      spritePath: pluginRelativePathSchema.optional(),
      cornerPath: pluginRelativePathSchema.optional()
    })
    .refine((art) => art.path || art.cornerPath, 'provide a path or cornerPath')
    .refine((art) => !art.spritePath || art.path, 'spritePath requires a strip path')
)

export const tolerantPluginComposerDecoration = lazyZodSchema(() =>
  z
    .object({
      path: pluginRelativePathSchema.optional().catch(undefined),
      spritePath: pluginRelativePathSchema.optional().catch(undefined),
      cornerPath: pluginRelativePathSchema.optional().catch(undefined)
    })
    .refine((art) => art.path || art.cornerPath)
    .transform((art) => (art.path ? art : { ...art, spritePath: undefined }))
    .optional()
    .catch(undefined)
)

export type PluginComposerDecorationArtifact = z.infer<typeof pluginComposerDecorationSchema>

// Registrations may come from a paired host. Only installed, size-limited composer images can paint.
function composerImageUrl(suffix: '-composer' | '-composer-sprite' | '-composer-corner') {
  return z.string().refine((url) => {
    const image = parsePluginImageUrl(url)
    return image?.kind === 'installed' && image.slot.endsWith(suffix)
  })
}

export const tolerantComposerDecorationRegistration = lazyZodSchema(() =>
  z
    .object({
      url: composerImageUrl('-composer').optional().catch(undefined),
      spriteUrl: composerImageUrl('-composer-sprite').optional().catch(undefined),
      cornerUrl: composerImageUrl('-composer-corner').optional().catch(undefined)
    })
    .refine((art) => art.url || art.cornerUrl)
    .transform((art) => (art.url ? art : { ...art, spriteUrl: undefined }))
    .optional()
    .catch(undefined)
)

export type PluginComposerDecoration = NonNullable<
  z.infer<typeof tolerantComposerDecorationRegistration>
>

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parsePluginImageUrl } from '../images/plugin-image-url'
import { pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'

export const pluginComposerDecorationSchema = lazyZodSchema(() =>
  z.strictObject({
    path: pluginRelativePathSchema,
    spritePath: pluginRelativePathSchema.optional()
  })
)

export const tolerantPluginComposerDecoration = lazyZodSchema(() =>
  z
    .object({
      path: pluginRelativePathSchema,
      spritePath: pluginRelativePathSchema.optional().catch(undefined)
    })
    .optional()
    .catch(undefined)
)

export type PluginComposerDecorationArtifact = z.infer<typeof pluginComposerDecorationSchema>

// Registrations may come from a paired host. Only installed, size-limited composer images can paint.
function composerImageUrl(sprite: boolean) {
  return z.string().refine((url) => {
    const image = parsePluginImageUrl(url)
    return (
      image?.kind === 'installed' && image.slot.endsWith(sprite ? '-composer-sprite' : '-composer')
    )
  })
}

export const tolerantComposerDecorationRegistration = lazyZodSchema(() =>
  z
    .object({
      url: composerImageUrl(false),
      spriteUrl: composerImageUrl(true).optional().catch(undefined)
    })
    .optional()
    .catch(undefined)
)

export type PluginComposerDecoration = NonNullable<
  z.infer<typeof tolerantComposerDecorationRegistration>
>

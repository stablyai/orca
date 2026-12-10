import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_REGISTERED_IMAGE_MAX_BYTES } from '../images/plugin-registered-image'
import { WORKER_ONLY, spec } from './plugin-host-method-spec'

/** Registered images for components panels (host API 1.11); spread into PLUGIN_WORKER_ACTIONS_API. */

const imagesRegisterParams = lazyZodSchema(() =>
  z.strictObject({
    data: z
      .custom<ArrayBuffer | Uint8Array>(
        (value) => value instanceof ArrayBuffer || value instanceof Uint8Array,
        'data must be an ArrayBuffer or Uint8Array'
      )
      .refine(
        (value) => value.byteLength <= PLUGIN_REGISTERED_IMAGE_MAX_BYTES,
        'data exceeds 8 MiB'
      )
      // Names the type in the generated reference, which otherwise prints unrepresentable as JSON.
      .meta({ type: ['ArrayBuffer', 'Uint8Array'] })
  })
)
const imagesRegisterResult = lazyZodSchema(() =>
  z.object({ src: z.string().regex(/^orca-image:[0-9a-f]{64}$/) })
)

export const PLUGIN_IMAGES_API = {
  'images.register': spec({
    summary:
      "Keeps an image's bytes (a static PNG, JPEG or WebP up to 8 MiB and 4096 px a side) for the plugin's components panels and resolves with `src` (`orca-image:<sha256>`) for `Image` or a Markdown image. Orca keeps them in memory, while the plugin stays enabled, up to 64 MiB a plugin, dropping the least recently shown first. `invalid_params` for anything else.",
    since: 11,
    scope: 'plugin-private',
    capability: null,
    mutation: false,
    surfaces: WORKER_ONLY,
    params: imagesRegisterParams,
    result: imagesRegisterResult
  })
}

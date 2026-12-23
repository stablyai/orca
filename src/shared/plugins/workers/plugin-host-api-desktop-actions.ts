import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PLUGIN_EXTERNAL_URL_MAX_LENGTH = 8192
export const PLUGIN_EXTERNAL_URL_PROTOCOLS: readonly string[] = ['http:', 'https:', 'mailto:']
export const PLUGIN_SAVE_AS_MAX_BYTES = 64 * 1024 * 1024

export function isPluginExternalUrl(url: string): boolean {
  try {
    return PLUGIN_EXTERNAL_URL_PROTOCOLS.includes(new URL(url).protocol)
  } catch {
    return false
  }
}

export const shellOpenExternalParams = lazyZodSchema(() =>
  z.strictObject({
    url: z
      .string()
      .min(1)
      .max(PLUGIN_EXTERNAL_URL_MAX_LENGTH)
      .refine(isPluginExternalUrl, 'url must be an http:, https: or mailto: URL')
  })
)
/** `reason`, when not opened: the person said no, or nobody could be asked (Orca's window hidden). */
export const shellOpenExternalResult = lazyZodSchema(() =>
  z.object({
    opened: z.boolean(),
    reason: z.enum(['cancelled', 'consent-unavailable']).optional()
  })
)

const saveAsDataSchema = lazyZodSchema(() =>
  z.union([
    z.string().max(PLUGIN_SAVE_AS_MAX_BYTES),
    // Why Uint8Array too: IPC between Orca's own processes may hand bytes over as a view.
    z
      .custom<ArrayBuffer | Uint8Array>(
        (value) => value instanceof ArrayBuffer || value instanceof Uint8Array,
        'data must be a string or ArrayBuffer'
      )
      .refine((value) => value.byteLength <= PLUGIN_SAVE_AS_MAX_BYTES, 'data exceeds 64 MiB')
      // Names the type in the generated reference, which otherwise prints unrepresentable as JSON.
      .meta({ type: 'ArrayBuffer' })
  ])
)
export const filesSaveAsParams = lazyZodSchema(() =>
  z.strictObject({
    suggestedName: z.string().min(1).max(255).optional(),
    mimeType: z.string().min(1).max(255).optional(),
    data: saveAsDataSchema
  })
)
/** The chosen path never reaches the plugin; a cancelled dialog is a result, not an error. */
export const filesSaveAsResult = lazyZodSchema(() =>
  z.object({ status: z.enum(['saved', 'cancelled']) })
)

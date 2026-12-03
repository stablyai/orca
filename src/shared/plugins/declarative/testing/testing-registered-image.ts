import { readPluginImageHeader } from '../../images/plugin-image-format'
import { pluginRegisteredImageSrc } from '../../images/plugin-registered-image'

type RegisterParams = { data: ArrayBuffer | Uint8Array }

function imageBytes(data: ArrayBuffer | Uint8Array): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data)
}

/** Why Orca refuses these bytes for `images.register` (the same header check), or null. */
export function imagesRegisterRefusal(params: unknown): string | null {
  const data =
    typeof params === 'object' && params !== null && 'data' in params ? params.data : null
  const isBytes = data instanceof ArrayBuffer || data instanceof Uint8Array
  return isBytes && typeof readPluginImageHeader(imageBytes(data)) !== 'string'
    ? null
    : 'data must be a static PNG, JPEG or WebP image of at most 4096 px a side'
}

/** `images.register` as Orca answers it: the same `orca-image:` name for the same bytes.
 *  Why WebCrypto: the test kit also runs where `node:crypto` is absent. */
export async function answerImagesRegister(params: RegisterParams): Promise<{ src: string }> {
  const bytes = new Uint8Array(imageBytes(params.data))
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes))
  const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return { src: pluginRegisteredImageSrc(sha256) }
}

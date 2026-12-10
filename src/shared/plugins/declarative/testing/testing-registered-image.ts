import { readPluginImageHeader } from '../../images/plugin-image-format'
import { pluginRegisteredImageSrc } from '../../images/plugin-registered-image'

export const REGISTERED_IMAGE_REFUSAL =
  'data must be a static PNG, JPEG or WebP image of at most 4096 px a side'

/** A copy of the bytes `images.register` was given when Orca would keep them (the same header
 *  check), or null. Why a copy: the caller may reuse its buffer before the answer names them. */
export function registeredImageBytes(params: unknown): Uint8Array<ArrayBuffer> | null {
  const data =
    typeof params === 'object' && params !== null && 'data' in params ? params.data : null
  if (!(data instanceof ArrayBuffer) && !(data instanceof Uint8Array)) {
    return null
  }
  const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data.slice(0))
  return typeof readPluginImageHeader(bytes) === 'string' ? null : bytes
}

/** `images.register` as Orca answers it: the same `orca-image:` name for the same bytes.
 *  Why WebCrypto: the test kit also runs where `node:crypto` is absent. */
export async function answerImagesRegister(params: {
  data: Uint8Array<ArrayBuffer>
}): Promise<{ src: string }> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', params.data))
  const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return { src: pluginRegisteredImageSrc(sha256) }
}

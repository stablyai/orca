import { readPluginImageHeader } from '../../images/plugin-image-format'
import { pluginRegisteredImageSrc } from '../../images/plugin-registered-image'
import { hostError } from './testing-host-error'

/** `images.register` as Orca answers it: the same header check, the same `orca-image:` name.
 *  Why WebCrypto: the test kit also runs where `node:crypto` is absent. */
export async function answerImagesRegister(params: {
  data: ArrayBuffer | Uint8Array
}): Promise<{ src: string }> {
  const bytes =
    params.data instanceof Uint8Array ? new Uint8Array(params.data) : new Uint8Array(params.data)
  if (typeof readPluginImageHeader(bytes) === 'string') {
    throw hostError(
      'invalid_params',
      'data must be a static PNG, JPEG or WebP image of at most 4096 px a side'
    )
  }
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes))
  const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return { src: pluginRegisteredImageSrc(sha256) }
}

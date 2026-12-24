// Lone surrogates make encodeURIComponent/encodeURI throw. Not toWellFormed() (Android WebView <111) and no lookbehind (WebKit <16.4).
const LONE_SURROGATE = /[\uD800-\uDFFF]/gu

/** Replace lone UTF-16 surrogates with U+FFFD while leaving valid surrogate pairs intact. */
export function replaceLoneSurrogates(value: string): string {
  return value.replace(LONE_SURROGATE, '\uFFFD')
}

function encodeWellFormed(nativeEncode: (value: string) => string, value: string): string {
  try {
    return nativeEncode(value)
  } catch (error) {
    if (error instanceof URIError) {
      // Why: scan only after the throw so well-formed text, the common case, costs nothing extra.
      return nativeEncode(replaceLoneSurrogates(String(value)))
    }
    throw error
  }
}

/** encodeURIComponent that encodes lone surrogates (e.g. a clipped emoji) as U+FFFD instead of throwing. */
export function encodeWellFormedURIComponent(value: string): string {
  return encodeWellFormed(encodeURIComponent, value)
}

/** encodeURI that encodes lone surrogates (e.g. a clipped emoji) as U+FFFD instead of throwing. */
export function encodeWellFormedURI(value: string): string {
  return encodeWellFormed(encodeURI, value)
}

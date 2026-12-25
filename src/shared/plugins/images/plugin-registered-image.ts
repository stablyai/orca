/**
 * Images a plugin's worker hands Orca with `images.register`, so a components panel can show
 * pictures it did not ship (a decoded attachment, a rendered chart). Why a name instead of bytes in
 * the tree: a render tree caps at 512 KiB and is resent on every render, while a name is ~75 chars.
 * The name is the SHA-256 of the bytes, scoped to the plugin that registered them.
 */

export const PLUGIN_REGISTERED_IMAGE_PREFIX = 'orca-image:'

/** One registered image; the same cap as an `Image` file inside the plugin. */
export const PLUGIN_REGISTERED_IMAGE_MAX_BYTES = 8 * 1024 * 1024

const REGISTERED_IMAGE_SRC = /^orca-image:([0-9a-f]{64})$/

export function pluginRegisteredImageSrc(sha256: string): string {
  return `${PLUGIN_REGISTERED_IMAGE_PREFIX}${sha256}`
}

/** The SHA-256 a registered image's `src` names, or null for any other string. */
export function pluginRegisteredImageSha(src: string): string | null {
  return REGISTERED_IMAGE_SRC.exec(src)?.[1] ?? null
}

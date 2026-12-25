const MAX_EMULATOR_URL_LENGTH = 8192

/** A trimmed web link or deep link; null when it has no scheme, or has spaces or control characters.
 *  Requiring a scheme also keeps a link from being read as a command-line option. */
export function parseEmulatorUrl(raw: string): string | null {
  const link = raw.trim()
  return link.length <= MAX_EMULATOR_URL_LENGTH &&
    // oxlint-disable-next-line no-control-regex -- control characters are what this rejects.
    /^[a-z][a-z0-9+.-]*:[^\s\u0000-\u001f\u007f]+$/i.test(link)
    ? link
    : null
}

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

// Why: tabs/newlines survive; other control characters have no place in rendered text.
export function normalizeNotionText(value: unknown): string {
  return typeof value === 'string'
    ? value
        .replace(/\r\n?|[\u2028\u2029]/g, '\n')
        // oxlint-disable-next-line no-control-regex -- stripping control characters is the point
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    : ''
}

/** Escapes text that sits mid-line: HTML, entities, emphasis, links, images, code, math, tables. */
export function escapeInlineMarkdown(text: string): string {
  return text.replace(/[\\`*_[\]<>&|~$#!]/g, '\\$&')
}

/** Escapes a text segment, turning bare URLs into explicit links so escapes cannot corrupt them. */
export function escapeTextWithBareLinks(text: string): string {
  return text
    .split(/((?:https?:\/\/|www\.)[^\s<>]*[^\s<>.,:;!?'"()[\]*_~|\\`])/i)
    .map((part, index) => {
      // Why: split() puts the captured URLs at odd indexes.
      const url =
        index % 2 ? toSafeMarkdownUrl(/^www\./i.test(part) ? `http://${part}` : part) : null
      return url ? `[${escapeInlineMarkdown(part)}](${url})` : escapeInlineMarkdown(part)
    })
    .join('')
}

/** Escapes what only starts a block at the beginning of a line (lists, setext, fences, directives). */
export function escapeMarkdownLineStart(line: string): string {
  // Why: leading indentation would turn page text into a code block.
  return line
    .replace(/^[ \t]+/, '')
    .replace(/^([-+=:])|^(\d+)([.)])/, (_match, mark, digits, dot) =>
      mark ? `\\${mark}` : `${digits}\\${dot}`
    )
}

/** Returns an encoded link destination, or null when the URL must not become a link. */
export function toSafeMarkdownUrl(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (!LINK_PROTOCOLS.has(url.protocol)) {
    return null
  }
  return url.href.replace(
    /[\s()<>\\`|]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
  )
}

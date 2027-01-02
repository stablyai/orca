// Matches one Markdown image destination against a Bot Item comment's own committed/staged
// attachments. Kept free of the Markdown scanner so the mobile renderer can resolve images with its
// own parser without pulling in the desktop chat-math grammar.
import { isCommittedAgentSessionAttachmentPath } from '../agent-session/agent-session-attachments'
import type { BotItemCommentImage } from './items/bot-items'

const SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:/
const PERCENT_RUN = /(?:%[0-9A-Fa-f]{2})+/g

function pathBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts.at(-1) ?? ''
}

function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

function safeEncodeURIComponent(value: string): string | null {
  try {
    return encodeURIComponent(value)
  } catch {
    return null
  }
}

/** Decodes valid UTF-8 percent sequences inside a run while preserving malformed byte sequences. */
function decodePercentRun(run: string): string {
  const whole = safeDecodeURIComponent(run)
  if (whole !== null) {
    return whole
  }
  let out = ''
  for (let index = 0; index < run.length;) {
    let decoded: string | null = null
    for (let bytes = 1; bytes <= 4 && index + bytes * 3 <= run.length; bytes += 1) {
      const part = safeDecodeURIComponent(run.slice(index, index + bytes * 3))
      if (part !== null) {
        decoded = part
        index += bytes * 3
        break
      }
    }
    if (decoded !== null) {
      out += decoded
    } else {
      out += run.slice(index, index + 3)
      index += 3
    }
  }
  return out
}

/** Decodes valid percent escapes while keeping malformed escapes (such as `%ZZ`) literal. */
function decodeAttachmentPercentEscapes(value: string): string {
  const full = safeDecodeURIComponent(value)
  if (full !== null) {
    return full
  }
  return value.replace(PERCENT_RUN, decodePercentRun)
}

/** True for a flat attachment filename: no directories, traversal or NUL bytes. */
function isFlatFilename(name: string): boolean {
  return (
    Boolean(name) &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0')
  )
}

/**
 * Destination spellings that identify one attachment, in a precedence independent of whether the
 * parser hands back the authored form (`a b.png`) or the encoded URL (`a%20b.png`). The decoded
 * filename is the identity; the raw spelling keeps literal percent sequences such as `100%20done.png`
 * matching, and the encoded spelling covers destinations authored with literal spaces.
 */
function attachmentFilenameCandidates(rawSrc: string): string[] {
  let target = rawSrc.trim()
  if (target.startsWith('<') && target.endsWith('>')) {
    target = target.slice(1, -1).trim()
  }
  if (!target || SCHEME_PREFIX.test(target) || target.startsWith('/') || target.startsWith('\\')) {
    return []
  }
  while (target.startsWith('./')) {
    target = target.slice(2)
  }
  if (!target) {
    return []
  }
  const queryOrHash = target.search(/[?#]/)
  const variants = queryOrHash > 0 ? [target, target.slice(0, queryOrHash)] : [target]
  const candidates: string[] = []
  const push = (name: string): void => {
    if (isFlatFilename(name) && !candidates.includes(name)) {
      candidates.push(name)
    }
  }
  for (const variant of variants) {
    // Escapes and character references are already decoded once at the Markdown parser/renderer
    // boundary; decoding again would turn `a\\#b.png` into `a#b.png` or `a&amp;amp;b.png` into
    // `a&b.png` and falsely match a sibling attachment.
    const decoded = decodeAttachmentPercentEscapes(variant)
    if (!isFlatFilename(decoded)) {
      continue
    }
    push(decoded)
    push(variant)
    const encoded = safeEncodeURIComponent(decoded)
    if (encoded !== null && encoded !== decoded) {
      push(encoded)
    }
  }
  return candidates
}

/** True only for committed host attachment store files or explicitly staged pending uploads. */
export function isBotItemInlineEligibleImage(
  image: BotItemCommentImage,
  stagedPaths?: ReadonlySet<string>
): boolean {
  return (
    isCommittedAgentSessionAttachmentPath(image.path) ||
    Boolean(stagedPaths && stagedPaths.has(image.path))
  )
}

/** Match a single Markdown image destination strictly against this comment's eligible attachments. */
export function matchBotItemCommentImage(
  rawSrc: string | undefined,
  images: readonly BotItemCommentImage[],
  stagedPaths?: ReadonlySet<string>
): BotItemCommentImage | null {
  if (!rawSrc || images.length === 0) {
    return null
  }
  const candidates = attachmentFilenameCandidates(rawSrc)
  if (candidates.length === 0) {
    return null
  }
  const eligible = images.filter((image) => isBotItemInlineEligibleImage(image, stagedPaths))
  if (eligible.length === 0) {
    return null
  }
  for (const candidate of candidates) {
    const byName = eligible.find((image) => image.name === candidate)
    if (byName) {
      return byName
    }
    const byBasename = eligible.find((image) => pathBasename(image.path) === candidate)
    if (byBasename) {
      return byBasename
    }
  }
  return null
}

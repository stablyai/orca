// Text for outline previews, apart from the transcript projection so that a reader thread can load it.
import { iterateProcessOutputLines } from '#shared/process-observation/process-output-field-scanner'
import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'
import { stripInlineMarkdown } from '#shared/markdown/markdown-plain-inline'
import { isNativeChatDirectiveLine } from '#shared/native-chat/visuals/native-chat-visual-directive'

/** Cap previews on the host because the rail hides prose beyond two lines. */
export const AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS = 200

/** Cuts on a code-point boundary so a clipped emoji never leaves a lone surrogate. */
export function truncateOutlinePreview(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  const last = text.charCodeAt(maxChars - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars
  return text.slice(0, end).trimEnd()
}

// Far past the preview cap, so a link's address or a wrapped mark's closer is still read.
const REPLY_SCAN_MAX_CHARS = 4_000

/** A reply as preview prose: fenced code, directive lines, rules and markdown markers dropped, cut
 *  to the preview cap. */
export function outlineReplyProse(markdown: string): string {
  const paragraphs: string[] = []
  let inParagraph = false
  let length = 0
  const fences = createMarkdownFenceTracker()
  // Lazily, stopping at the limit: a reply can be many thousands of lines.
  for (const raw of iterateProcessOutputLines(markdown)) {
    const line = raw.trim()
    const continues = inParagraph
    inParagraph = false
    if (fences.consume(line) || fences.insideFence) {
      continue
    }
    if (isNativeChatDirectiveLine(raw)) {
      continue
    }
    const text = line.replace(/^(?:[#>]+|[-*+]|\d+[.)])\s+/, '')
    if (!/[\p{L}\p{N}]/u.test(text)) {
      continue
    }
    // Bold can wrap onto the next line, so a paragraph is cleaned as a whole.
    paragraphs.push(continues && text === line ? `${paragraphs.pop()}\n${text}` : text)
    inParagraph = true
    length += text.length
    if (length > REPLY_SCAN_MAX_CHARS) {
      break
    }
  }
  return truncateOutlinePreview(
    paragraphs
      .map((text) => stripInlineMarkdown(text.slice(0, REPLY_SCAN_MAX_CHARS)))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
    AGENT_SESSION_OUTLINE_PREVIEW_MAX_CHARS
  )
}

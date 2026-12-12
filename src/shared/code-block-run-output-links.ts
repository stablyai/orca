import { extractTerminalHttpLinks } from './terminal/links/terminal-http-url-extraction'

/** A run's output split into plain text and web links; `url` is what opens, `text` what shows,
 *  `start` its offset in the output (a stable key). */
export type CodeBlockRunOutputSegment = { text: string; start: number; url?: string }

/** Only http(s) links are found, the same way the terminal finds them; the texts rejoin to `output`. */
export function codeBlockRunOutputSegments(output: string): CodeBlockRunOutputSegment[] {
  const segments: CodeBlockRunOutputSegment[] = []
  let at = 0
  for (const link of extractTerminalHttpLinks(output)) {
    if (link.startIndex > at) {
      segments.push({ text: output.slice(at, link.startIndex), start: at })
    }
    segments.push({
      text: output.slice(link.startIndex, link.endIndex),
      start: link.startIndex,
      url: link.url
    })
    at = link.endIndex
  }
  if (at < output.length) {
    segments.push({ text: output.slice(at), start: at })
  }
  return segments
}

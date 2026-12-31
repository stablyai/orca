// SOUL.md: who a bot is. Seeded with a starter line the owner replaces; its first paragraph describes the bot.
import {
  createMarkdownFenceRangeCursor,
  getMarkdownFenceRanges
} from './markdown/markdown-fence-scanner'

export function starterSoul(name: string): string {
  return `# ${name}\n\nDescribe ${name} here: what it is for, how it talks, and what it must never do.\n`
}

const STARTER_LINE = /^Describe .+ here: what it is for, how it talks, and what it must never do\.$/

/** SOUL.md is empty, only its heading, or still the starter: its heading and the starter line. */
export function isStarterSoul(soul: string): boolean {
  const [heading, line = '', ...rest] = soul.trim().split(/\r?\n\s*\r?\n/, 3)
  return (
    heading === '' ||
    (/^# .+$/.test(heading) && (line === '' || STARTER_LINE.test(line)) && rest.length === 0)
  )
}

const HEADING_LINE = /^ {0,3}#{1,6}[ \t].*$/gm

// Its paragraphs, each on one line; a heading outside a code block ends at its own line, as in Markdown.
function paragraphsOf(soul: string): string[] {
  const text = soul.replace(/\r\n/g, '\n')
  const isInFence = createMarkdownFenceRangeCursor(getMarkdownFenceRanges(text))
  return text
    .replace(HEADING_LINE, (line, start: number) => (isInFence(start) ? line : `\n${line}\n`))
    .trim()
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
}

// `#support answers questions.` is a sentence opening with a channel name; `#support bot` is a heading typed without its space.
const HEADING_ENTRY = /^#(?![\p{Ll}\d]\S*\s.*[.!?\u3002\uff01\uff1f]$)/u

// \u2022 and \u2013 are the bullets text pasted from a document has; a lead-in may close its emphasis after the colon.
const LIST_ENTRY = /^(?:[-*+\u2022\u2013]|\d+[.)])\s/
const LIST_LEAD_IN = /[:\uff1a][*_]*$/

/** The first paragraph that isn't a heading or the starter line, with the list it introduces; null when there is none. */
export function soulDescription(soul: string): string | null {
  const entries = paragraphsOf(soul)
  // The starter line keeps the name the bot was created with, so a renamed bot's is matched by shape.
  const start = entries.findIndex(
    (entry) => !HEADING_ENTRY.test(entry) && !STARTER_LINE.test(entry)
  )
  if (start === -1) {
    return null
  }
  let end = start + 1
  if (LIST_LEAD_IN.test(entries[start])) {
    while (end < entries.length && LIST_ENTRY.test(entries[end])) {
      end += 1
    }
  }
  return entries.slice(start, end).join(' ')
}

export type ShortcutStoryReference = {
  storyId: number
  /** Set for story URLs; a bare SC-123 id does not name a workspace. */
  workspaceSlug: string | null
}

const STORY_PATH = /^\/([^/]+)\/story\/(\d+)(?:\/|$)/
const BARE_ID_SOURCE = String.raw`(?<![\w-])[Ss][Cc]-(\d{1,9})(?![\w-])`

export function parseShortcutStoryUrl(href: string | undefined): ShortcutStoryReference | null {
  if (!href) {
    return null
  }
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'app.shortcut.com') {
    return null
  }
  const match = STORY_PATH.exec(url.pathname)
  if (!match) {
    return null
  }
  let slug: string
  try {
    slug = decodeURIComponent(match[1])
  } catch {
    return null
  }
  return { workspaceSlug: slug.toLowerCase(), storyId: Number(match[2]) }
}

export type ShortcutTextSegment = { text: string; storyId?: number }

/** Splits prose on bare story ids such as SC-123 or sc-123; other text is kept verbatim. */
export function splitShortcutStoryIds(text: string): ShortcutTextSegment[] {
  const segments: ShortcutTextSegment[] = []
  let last = 0
  for (const match of text.matchAll(new RegExp(BARE_ID_SOURCE, 'g'))) {
    const storyId = Number(match[1])
    if (storyId < 1) {
      continue
    }
    if (match.index > last) {
      segments.push({ text: text.slice(last, match.index) })
    }
    segments.push({ text: match[0], storyId })
    last = match.index + match[0].length
  }
  if (last < text.length || segments.length === 0) {
    segments.push({ text: text.slice(last) })
  }
  return segments
}

export function formatShortcutStoryId(storyId: number): string {
  return `SC-${storyId}`
}

export type ShortcutStoryReference = {
  storyId: number
  workspaceSlug: string
}

const STORY_PATH = /^\/([^/]+)\/story\/(\d+)(?:\/|$)/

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

export function formatShortcutStoryId(storyId: number): string {
  return `SC-${storyId}`
}

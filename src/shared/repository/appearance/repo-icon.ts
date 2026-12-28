import { validateRasterImageDataUri } from '../../file-preview/image-data-uri'

export type RepoIconImageSource = 'upload' | 'file' | 'favicon' | 'github'

export type RepoIcon =
  | { type: 'lucide'; name: string }
  | { type: 'emoji'; emoji: string }
  /** One or two characters drawn on the project color, like an avatar monogram. */
  | { type: 'letters'; text: string }
  /** `picked` marks a GitHub avatar the user chose, as detection saves the same avatar by itself. */
  | { type: 'image'; src: string; source: RepoIconImageSource; label?: string; picked?: true }

/** What a project shows when the user picked no icon and its files have no logo. */
export type DefaultProjectIcon = 'github-avatar' | 'letters'

export const MAX_REPO_ICON_UPLOAD_BYTES = 256 * 1024
export const MAX_REPO_ICON_DATA_URL_LENGTH = 400 * 1024

const LUCIDE_ICON_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]*$/
const isRepoIconImageSource = (value: string): value is RepoIconImageSource =>
  value === 'upload' || value === 'file' || value === 'favicon' || value === 'github'

export function faviconUrlFromWebsite(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return null
  }

  try {
    const url = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) {
      return null
    }
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(url.hostname)}&sz=64`
  } catch {
    return null
  }
}

type GitHubAvatarSlug = { owner: string; repo: string; host?: string }

/** Same-name forks use the parent avatar; renamed forks keep their own identity. */
export function githubAvatarSlug(
  origin: GitHubAvatarSlug | null | undefined,
  upstream: GitHubAvatarSlug | null | undefined
): GitHubAvatarSlug | null {
  const renamedFork =
    origin && upstream && origin.repo.toLowerCase() !== upstream.repo.toLowerCase()
  return renamedFork ? origin : (upstream ?? origin ?? null)
}

export function githubAvatarIcon(slug: GitHubAvatarSlug): RepoIcon {
  const host = normalizeGitHubAvatarHost(slug.host)
  return {
    type: 'image',
    src: `https://${host}/${encodeURIComponent(slug.owner)}.png?size=64`,
    source: 'github',
    label: `${slug.owner}/${slug.repo}`
  }
}

export function isPickedGitHubAvatar(icon: RepoIcon | null | undefined): boolean {
  return icon?.type === 'image' && icon.source === 'github' && icon.picked === true
}

export function pickedGitHubAvatar(avatar: RepoIcon): RepoIcon {
  return avatar.type === 'image' && avatar.source === 'github'
    ? { ...avatar, picked: true }
    : avatar
}

/** A refreshed avatar stays the user's choice if the one it replaces was. */
export function refreshedGitHubAvatar(
  avatar: RepoIcon,
  previous: RepoIcon | null | undefined
): RepoIcon {
  return isPickedGitHubAvatar(previous) ? pickedGitHubAvatar(avatar) : avatar
}

/** The saved icon to draw; null means the default letters. */
export function visibleRepoIcon(
  icon: RepoIcon | null | undefined,
  defaultIcon: DefaultProjectIcon | undefined
): RepoIcon | null {
  const hidden =
    defaultIcon === 'letters' &&
    icon?.type === 'image' &&
    icon.source === 'github' &&
    !isPickedGitHubAvatar(icon)
  return hidden ? null : (icon ?? null)
}

export function isGitHubAvatarOf(
  icon: RepoIcon | null | undefined,
  slug: GitHubAvatarSlug | null | undefined
): boolean {
  return (
    !!slug &&
    icon?.type === 'image' &&
    icon.source === 'github' &&
    icon.label?.trim().toLowerCase() === `${slug.owner}/${slug.repo}`.toLowerCase()
  )
}

function normalizeGitHubAvatarHost(rawHost?: string): string {
  const candidate = rawHost?.trim().toLowerCase() || 'github.com'
  try {
    const url = new URL(`https://${candidate}`)
    // Accept bare hosts including canonical :443; reject credentials, paths, query and hash.
    return !url.username &&
      !url.password &&
      (url.host === candidate || `${url.host}:443` === candidate) &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
      ? url.host
      : 'github.com'
  } catch {
    return 'github.com'
  }
}

function computeIsSupportedImageSrc(src: string, source: RepoIconImageSource): boolean {
  if (source === 'upload') {
    return (
      /^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/i.test(src) &&
      validateRasterImageDataUri(src) !== null
    )
  }

  if (source === 'file') {
    return (
      /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(src) &&
      validateRasterImageDataUri(src) !== null
    )
  }

  let url: URL
  try {
    url = new URL(src)
  } catch {
    return false
  }
  if (url.protocol !== 'https:') {
    return false
  }

  if (source === 'github') {
    // Why: only owner-avatar paths; no credentials (GHES hosts may be internal).
    return !url.username && !url.password && /^\/[^/?#]+\.png$/i.test(url.pathname)
  }

  return url.hostname === 'www.google.com' && url.pathname === '/s2/favicons'
}

type ImageSrcVerdict = { src: unknown; source: unknown; supported: boolean }

/** Hydration reuses persisted icon objects; cache costly data-URI validation without retaining replaced icons.
 * Recheck src/source on hits to reject stale verdicts after in-place mutation. */
const imageSrcVerdicts = new WeakMap<object, ImageSrcVerdict>()

function isSupportedImageSrc(
  candidate: Record<string, unknown>,
  src: string,
  source: RepoIconImageSource
): boolean {
  const cached = imageSrcVerdicts.get(candidate)
  if (cached && cached.src === candidate.src && cached.source === candidate.source) {
    return cached.supported
  }
  const supported = computeIsSupportedImageSrc(src, source)
  imageSrcVerdicts.set(candidate, { src: candidate.src, source: candidate.source, supported })
  return supported
}

const graphemeSegmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null

export const segmentMonogramGraphemes = (text: string): string[] =>
  graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(text), (part) => part.segment)
    : Array.from(text)

export const MAX_REPO_MONOGRAM_CHARACTERS = 2

/** Letters and digits only, at most two grapheme clusters, so the mark stays legible at 16px. */
export function sanitizeRepoMonogramText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const graphemes = segmentMonogramGraphemes(value.trim().normalize('NFC')).filter(
    (g) => g.length <= 16 && /^[\p{L}\p{N}][\p{L}\p{N}\p{M}\u200C\u200D]*$/u.test(g)
  )
  return graphemes.length > 0 ? graphemes.slice(0, MAX_REPO_MONOGRAM_CHARACTERS).join('') : null
}

export function sanitizeRepoIcon(value: unknown): RepoIcon | null | undefined {
  if (value === undefined) {
    return undefined
  }
  if (value === null) {
    return null
  }
  if (!value || typeof value !== 'object') {
    return undefined
  }

  const candidate = value as Record<string, unknown>
  if (candidate.type === 'lucide') {
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : ''
    if (!LUCIDE_ICON_NAME_PATTERN.test(name) || name.length > 40) {
      return undefined
    }
    return { type: 'lucide', name }
  }

  if (candidate.type === 'emoji') {
    const emoji = typeof candidate.emoji === 'string' ? candidate.emoji.trim() : ''
    if (!emoji || emoji.length > 16) {
      return undefined
    }
    return { type: 'emoji', emoji }
  }

  if (candidate.type === 'letters') {
    const text = sanitizeRepoMonogramText(candidate.text)
    return text ? { type: 'letters', text } : undefined
  }

  if (candidate.type === 'image') {
    const src = typeof candidate.src === 'string' ? candidate.src.trim() : ''
    const source = typeof candidate.source === 'string' ? candidate.source : ''
    if (!isRepoIconImageSource(source) || src.length > MAX_REPO_ICON_DATA_URL_LENGTH) {
      return undefined
    }
    if (!isSupportedImageSrc(candidate, src, source)) {
      return undefined
    }
    const label = typeof candidate.label === 'string' ? candidate.label.trim().slice(0, 80) : ''
    return {
      type: 'image',
      src,
      source: source as RepoIconImageSource,
      ...(label ? { label } : {}),
      ...(source === 'github' && candidate.picked === true ? { picked: true } : {})
    }
  }

  return undefined
}

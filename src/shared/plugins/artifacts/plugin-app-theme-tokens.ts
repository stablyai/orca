import { parsePluginImageUrl } from '../images/plugin-image-url'

// Why: this is a public, additive-only theme API. Exposing every main.css
// variable would make internal renderer refactors plugin-breaking changes.
export const PLUGIN_APP_THEME_TOKENS = [
  '--background',
  '--editor-surface',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--primary',
  '--primary-foreground',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--border',
  '--floating-border',
  '--menu-separator',
  '--input',
  '--ring',
  '--chart-1',
  '--chart-2',
  '--chart-3',
  '--chart-4',
  '--chart-5',
  '--sidebar',
  '--sidebar-foreground',
  '--sidebar-primary',
  '--sidebar-primary-foreground',
  '--sidebar-accent',
  '--sidebar-accent-foreground',
  '--sidebar-border',
  '--sidebar-ring',
  '--worktree-sidebar',
  '--worktree-sidebar-foreground',
  '--worktree-sidebar-accent',
  '--worktree-sidebar-accent-foreground',
  '--worktree-sidebar-border',
  '--worktree-sidebar-section-divider',
  '--worktree-sidebar-ring',
  '--worktree-sidebar-active',
  '--worktree-sidebar-active-border',
  '--host-badge',
  '--host-badge-foreground',
  '--tab-bar',
  '--tab-active',
  '--tab-active-foreground',
  // Deprecated: ignored, kept so existing plugin themes load without errors.
  '--tab-active-indicator',
  '--tab-inactive',
  '--tab-inactive-foreground',
  '--split-divider',
  '--split-divider-hover',
  '--chat-user-message',
  '--chat-bold-foreground',
  '--chat-muted-foreground',
  '--chat-inline-code',
  '--chat-inline-code-foreground',
  '--chat-inline-code-border',
  '--chat-code-block',
  '--chat-selection',
  '--chat-selection-foreground',
  '--text-link',
  '--theme-accent-foreground',
  '--editor-selection',
  '--diff-added',
  '--diff-added-background',
  '--diff-added-emphasis',
  '--diff-added-gutter',
  '--diff-removed',
  '--diff-removed-background',
  '--diff-removed-emphasis',
  '--diff-removed-gutter',
  '--git-decoration-added',
  '--git-decoration-modified',
  '--git-decoration-deleted',
  '--git-decoration-renamed',
  '--git-decoration-untracked',
  '--git-decoration-copied',
  '--git-decoration-ignored'
] as const

/** Every theme sets these; the rest are optional and derived from them when omitted. */
export const PLUGIN_APP_THEME_REQUIRED_TOKENS = ['--background', '--foreground'] as const

export type PluginThemeDerivationRule = readonly string[] | { mixForeground: number; into?: string }

export type PluginThemeBackgroundStyle = {
  opacity?: number
  size?: 'cover' | 'contain' | 'tile'
  position?: 'center' | 'top' | 'bottom' | 'left' | 'right'
}

export type PluginThemeBackgroundRegistration = PluginThemeBackgroundStyle & {
  url: string
  videoUrl?: string
}

const VALID_SIZES: Record<string, NonNullable<PluginThemeBackgroundStyle['size']>> = {
  cover: 'cover',
  contain: 'contain',
  tile: 'tile'
}
const VALID_POSITIONS: Record<string, NonNullable<PluginThemeBackgroundStyle['position']>> = {
  center: 'center',
  top: 'top',
  bottom: 'bottom',
  left: 'left',
  right: 'right'
}

function isInstalledPluginImageUrl(value: unknown): value is string {
  return typeof value === 'string' && parsePluginImageUrl(value)?.kind === 'installed'
}

function readOwnField(value: object, key: string): unknown {
  return Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined
}

/** Zero-Zod runtime check matching tolerantPluginThemeBackgroundRegistration for renderer boot. */
export function parseTolerantPluginThemeBackgroundRegistration(
  value: unknown
): PluginThemeBackgroundRegistration | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const url = readOwnField(value, 'url')
  if (!isInstalledPluginImageUrl(url)) {
    return undefined
  }
  const result: PluginThemeBackgroundRegistration = { url }
  const videoUrl = readOwnField(value, 'videoUrl')
  if (isInstalledPluginImageUrl(videoUrl)) {
    result.videoUrl = videoUrl
  }
  const opacity = readOwnField(value, 'opacity')
  if (typeof opacity === 'number' && Number.isFinite(opacity) && opacity >= 0 && opacity <= 1) {
    result.opacity = opacity
  }
  const size = readOwnField(value, 'size')
  if (typeof size === 'string' && Object.hasOwn(VALID_SIZES, size)) {
    result.size = VALID_SIZES[size]
  }
  const position = readOwnField(value, 'position')
  if (typeof position === 'string' && Object.hasOwn(VALID_POSITIONS, position)) {
    result.position = VALID_POSITIONS[position]
  }
  return result
}

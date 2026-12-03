import type { PluginThemeDerivationRule } from './plugin-theme-artifact'

/** A derivation, or `tint`: `color-mix(in srgb, <tint> <percent>%, <into> or transparent)`. */
export type PluginThemeCssFallbackRule =
  | PluginThemeDerivationRule
  | { tint: string; percent: number; into?: string }

const tint = (token: string, light: number, dark: number) => ({
  light: { tint: token, percent: light },
  dark: { tint: token, percent: dark }
})

/**
 * What main.css paints for a token the theme omits (or the contrast check drops), derived from
 * whatever the theme did paint. Never painted; the contrast check and the token reference read
 * it. Internal chat colors appear so the chat bubble is checked against its real text. Keep in
 * sync with main.css.
 */
const PLUGIN_APP_THEME_CSS_FALLBACKS: Record<
  string,
  PluginThemeCssFallbackRule | Record<'light' | 'dark', PluginThemeCssFallbackRule>
> = {
  '--tab-bar': ['--card'],
  // Why per base: a white light --card can't be lifted, so light recesses the inactive tabs.
  // Why the shallow mixes: the contrast check judges a theme's own tab colors at these levels, as
  // it always has. main.css paints deeper (8% / 11%); tab-contrast-mix.ts keeps that from
  // reading worse than these for an app theme.
  '--tab-active': { light: ['--tab-bar'], dark: { mixForeground: 6, into: '--tab-bar' } },
  '--tab-active-foreground': ['--foreground'],
  '--tab-active-indicator': ['--tab-active-foreground'],
  '--tab-inactive': { light: { mixForeground: 4, into: '--tab-bar' }, dark: ['--tab-bar'] },
  '--tab-inactive-foreground': ['--muted-foreground'],
  '--card-frame-border': tint('--foreground', 12, 10),
  '--card-frame-border-focused': tint('--foreground', 32, 26),
  '--pill-hover-bg': tint('--foreground', 5, 6),
  // Light follows --tab-contrast-mix (8% default, lowered per theme by tab-contrast-mix.ts).
  '--pill-active-bg': tint('--foreground', 8, 14),
  '--pill-active-border': tint('--foreground', 14, 18),
  '--pill-active-bg-unfocused-group': tint('--foreground', 4, 6),
  '--pill-active-fg-unfocused-group': {
    light: { tint: '--tab-active-foreground', percent: 78 },
    dark: { tint: '--tab-active-foreground', percent: 82 }
  },
  '--strip-bg-unfocused-group': {
    light: { mixForeground: 4, into: '--tab-bar' },
    dark: { tint: '--tab-bar', percent: 55, into: '--background' }
  },
  '--strip-border': tint('--foreground', 8, 6),
  '--pane-card-border': tint('--foreground', 12, 8),
  '--pane-card-border-active': tint('--foreground', 32, 26),
  '--pane-card-header-fg': tint('--foreground', 64, 60),
  '--pane-card-header-active-fg': ['--foreground'],
  '--pane-card-sub-label-fg': tint('--foreground', 48, 38),
  '--pane-card-header-border': tint('--foreground', 10, 6),
  '--worktree-sidebar-active': tint('--worktree-sidebar-foreground', 8, 10),
  '--host-badge': { light: ['--accent'], dark: { tint: '--accent', percent: 80 } },
  '--host-badge-foreground': ['--muted-foreground'],
  '--diff-added': ['--git-decoration-added'],
  '--diff-removed': ['--git-decoration-deleted'],
  '--diff-added-background': tint('--diff-added', 13, 16),
  '--diff-added-emphasis': tint('--diff-added', 15, 20),
  '--diff-added-gutter': tint('--diff-added', 26, 30),
  '--diff-removed-background': tint('--diff-removed', 11, 18),
  '--diff-removed-emphasis': tint('--diff-removed', 15, 20),
  '--diff-removed-gutter': tint('--diff-removed', 22, 32),
  '--chat-diff-added': { mixForeground: 30, into: '--diff-added' },
  '--chat-diff-removed': { mixForeground: 30, into: '--diff-removed' },
  '--chat-link': { mixForeground: 30, into: '--text-link' },
  // At the default chat contrast setting.
  '--chat-canvas': { light: ['--background'], dark: { mixForeground: 5 } },
  '--chat-foreground': {
    light: { mixForeground: 88, into: '--chat-canvas' },
    dark: { mixForeground: 88, into: '--chat-canvas' }
  },
  '--chat-foreground-strong': {
    light: { mixForeground: 98, into: '--chat-canvas' },
    dark: { mixForeground: 98, into: '--chat-canvas' }
  },
  '--chat-user-message': {
    light: { mixForeground: 4, into: '--chat-canvas' },
    dark: { mixForeground: 7, into: '--chat-canvas' }
  },
  '--chat-bold-foreground': ['--chat-foreground'],
  '--chat-muted-foreground': {
    light: ['--muted-foreground'],
    dark: { tint: '--muted-foreground', percent: 83, into: '--chat-canvas' }
  },
  '--chat-code-foreground': { mixForeground: 85, into: '--chat-canvas' },
  '--chat-inline-code-foreground': ['--chat-code-foreground'],
  '--chat-inline-code-border': tint('--foreground', 9, 8),
  '--chat-inline-code': {
    light: { mixForeground: 4, into: '--chat-canvas' },
    dark: { tint: '--foreground', percent: 6 }
  },
  '--chat-code-block': {
    light: { mixForeground: 2, into: '--chat-canvas' },
    dark: { tint: '--foreground', percent: 3.5 }
  },
  '--chat-selection': {
    light: { tint: '--text-link', percent: 30, into: '--chat-canvas' },
    dark: { tint: '--text-link', percent: 40, into: '--chat-canvas' }
  },
  '--chat-selection-foreground': ['--foreground'],
  // Monaco paints this one, not main.css (plugin-monaco-theme.ts).
  '--editor-selection': { tint: '--ring', percent: 30 }
}

export function pluginAppThemeCssFallback(
  token: string,
  base: 'light' | 'dark'
): PluginThemeCssFallbackRule | undefined {
  const rule = PLUGIN_APP_THEME_CSS_FALLBACKS[token]
  return rule && 'light' in rule ? rule[base] : rule
}

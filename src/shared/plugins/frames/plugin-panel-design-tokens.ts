export const PANEL_AND_CHAT_VISUAL_DESIGN_TOKENS = [
  '--background',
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
  '--destructive',
  '--destructive-foreground',
  '--border',
  '--input',
  '--ring',
  '--radius',
  '--font-sans',
  '--font-mono'
] as const

/** Public design tokens injected into plugin frames as `--orca-<name>`. Grow additively. */
export const PANEL_DESIGN_TOKEN_ALLOWLIST = [
  ...PANEL_AND_CHAT_VISUAL_DESIGN_TOKENS,
  '--floating-border',
  '--menu-border',
  '--menu-separator',
  '--floating-surface',
  '--dialog-surface',
  '--status-success',
  '--status-warning',
  '--notice-surface',
  '--notice-border'
] as const

export const PANEL_DESIGN_TOKEN_SOURCES: Partial<
  Record<(typeof PANEL_DESIGN_TOKEN_ALLOWLIST)[number], string>
> = {
  '--floating-border': '--color-floating-border',
  '--menu-border': '--color-menu-border',
  '--menu-separator': '--color-menu-separator'
}

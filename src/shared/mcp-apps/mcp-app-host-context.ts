/** What a host tells a view about where it is drawn (`hostContext`), and Orca's theme in the standard variable names. */

import type { McpAppDisplayMode } from './mcp-app-protocol'
import type { McpAppViewAdmittedCsp } from './mcp-app-view-csp'
import type { McpAppToolDefinition } from './mcp-app-view-record'

export type McpAppContainerDimensions = {
  height?: number
  maxHeight?: number
  width?: number
  maxWidth?: number
}

export type McpAppHostContext = {
  toolInfo?: { tool: McpAppToolDefinition & { inputSchema: unknown } }
  theme?: 'light' | 'dark'
  styles?: { variables: Record<string, string> }
  displayMode?: McpAppDisplayMode
  availableDisplayModes?: McpAppDisplayMode[]
  containerDimensions?: McpAppContainerDimensions
  locale?: string
  timeZone?: string
  userAgent?: string
  platform?: 'web' | 'desktop' | 'mobile'
  deviceCapabilities?: { touch?: boolean; hover?: boolean }
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number }
}

/** Orca's theme as a view frame needs it: the tokens the inline visual already publishes. */
export type McpAppHostTheme = {
  colorScheme: 'light' | 'dark'
  tokens: Readonly<Record<string, string>>
}

// Values land in a view's stylesheet, so structural characters never pass.
function clean(value: string | undefined): string | undefined {
  const text = value?.replaceAll(/[{}<>;\\]/g, '').trim()
  return text ? text : undefined
}

/**
 * The specification's standard style variables, from Orca's tokens. Sizes and weights are Orca's
 * chat type scale; a token the theme lacks leaves its variables out, and the view's own default applies.
 */
export function mcpAppStyleVariables(theme: McpAppHostTheme): Record<string, string> {
  const token = (name: string): string | undefined => clean(theme.tokens[name])
  const background = token('--background')
  const foreground = token('--foreground')
  const muted = token('--muted')
  const mutedForeground = token('--muted-foreground')
  const border = token('--border')
  const destructive = token('--destructive')
  const radius = token('--radius')
  const entries: [string, string | undefined][] = [
    ['--color-background-primary', background],
    ['--color-background-secondary', token('--card') ?? muted],
    ['--color-background-tertiary', muted],
    ['--color-background-inverse', foreground],
    ['--color-background-ghost', 'transparent'],
    ['--color-background-info', token('--accent')],
    ['--color-background-danger', destructive],
    ['--color-background-disabled', muted],
    ['--color-text-primary', foreground],
    ['--color-text-secondary', mutedForeground],
    ['--color-text-tertiary', mutedForeground],
    ['--color-text-inverse', background],
    ['--color-text-info', token('--primary')],
    ['--color-text-danger', destructive],
    ['--color-text-disabled', mutedForeground],
    ['--color-text-ghost', mutedForeground],
    ['--color-border-primary', border],
    ['--color-border-secondary', token('--input') ?? border],
    ['--color-border-tertiary', border],
    ['--color-border-danger', destructive],
    ['--color-ring-primary', token('--ring')],
    ['--font-sans', token('--font-sans')],
    ['--font-mono', token('--font-mono')],
    ['--font-weight-normal', '400'],
    ['--font-weight-medium', '500'],
    ['--font-weight-semibold', '600'],
    ['--font-weight-bold', '700'],
    ['--font-text-xs-size', '11px'],
    ['--font-text-sm-size', '12px'],
    ['--font-text-md-size', '14px'],
    ['--font-text-lg-size', '16px'],
    ['--font-text-xs-line-height', '1.4'],
    ['--font-text-sm-line-height', '1.4'],
    ['--font-text-md-line-height', '1.5'],
    ['--font-text-lg-line-height', '1.5'],
    ['--font-heading-xs-size', '12px'],
    ['--font-heading-sm-size', '14px'],
    ['--font-heading-md-size', '16px'],
    ['--font-heading-lg-size', '18px'],
    ['--font-heading-xl-size', '20px'],
    ['--border-radius-xs', radius ? `calc(${radius} - 6px)` : undefined],
    ['--border-radius-sm', radius ? `calc(${radius} - 4px)` : undefined],
    ['--border-radius-md', radius ? `calc(${radius} - 2px)` : undefined],
    ['--border-radius-lg', radius],
    ['--border-radius-xl', radius ? `calc(${radius} + 4px)` : undefined],
    ['--border-radius-full', '9999px'],
    ['--border-width-regular', '1px']
  ]
  return Object.fromEntries(
    entries.filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

/**
 * What a client tells a view it can do (`hostCapabilities`). Tools and resources are offered even
 * while the agent rests: a call then answers that it is not running. `modelContext`: the client
 * attaches what a view saves for the model to the person's next message.
 */
export function mcpAppHostCapabilitiesOf(client: {
  csp: McpAppViewAdmittedCsp
  modelContext: boolean
}): Record<string, unknown> {
  return {
    openLinks: {},
    logging: {},
    serverTools: {},
    serverResources: {},
    message: { text: {} },
    ...(client.modelContext ? { updateModelContext: { text: {}, structuredContent: {} } } : {}),
    sandbox: { csp: client.csp, permissions: {} }
  }
}

/** Where a client draws a view right now; the rest of the host context follows from it. */
export type McpAppHostSurface = {
  theme: McpAppHostTheme
  displayMode: McpAppDisplayMode
  availableDisplayModes: McpAppDisplayMode[]
  /** The box a lifted view fills; an inline view sizes itself up to `maxInlineHeight`. */
  container: { width?: number; height?: number }
  maxInlineHeight: number
  platform: 'web' | 'desktop' | 'mobile'
  toolDefinition?: McpAppToolDefinition
  locale?: string
  timeZone?: string
  touch: boolean
  hover: boolean
}

export function mcpAppHostContextOf(surface: McpAppHostSurface): McpAppHostContext {
  const { toolDefinition: tool, container } = surface
  const width = container.width === undefined ? {} : { width: Math.round(container.width) }
  return {
    ...(tool
      ? { toolInfo: { tool: { ...tool, inputSchema: tool.inputSchema ?? { type: 'object' } } } }
      : {}),
    theme: surface.theme.colorScheme,
    styles: { variables: mcpAppStyleVariables(surface.theme) },
    displayMode: surface.displayMode,
    availableDisplayModes: surface.availableDisplayModes,
    containerDimensions:
      surface.displayMode === 'inline' || container.height === undefined
        ? { ...width, maxHeight: surface.maxInlineHeight }
        : { ...width, height: Math.round(container.height) },
    ...(surface.locale ? { locale: surface.locale } : {}),
    ...(surface.timeZone ? { timeZone: surface.timeZone } : {}),
    userAgent: 'orca',
    platform: surface.platform,
    deviceCapabilities: { touch: surface.touch, hover: surface.hover },
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 }
  }
}

/** The fields of `next` that differ from `previous`, as `host-context-changed` carries them; null when none do. */
export function changedMcpAppHostContext(
  previous: McpAppHostContext,
  next: McpAppHostContext
): Partial<McpAppHostContext> | null {
  const changed: Record<string, unknown> = {}
  const before: Record<string, unknown> = previous
  for (const [key, value] of Object.entries(next)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(value)) {
      changed[key] = value
    }
  }
  return Object.keys(changed).length > 0 ? changed : null
}

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  tolerantPluginThemeBackgroundRegistration,
  pluginThemeBackgroundSchema,
  tolerantPluginThemeBackground,
  type PluginThemeBackgroundArtifact
} from './plugin-theme-background'
import {
  pluginThemeComposerSchema,
  tolerantPluginThemeComposer,
  tolerantPluginThemeComposerRegistration,
  type PluginThemeComposer
} from './plugin-theme-composer'
import {
  pluginThemeTokenColorsSchema,
  tolerantPluginThemeTokenColors,
  type PluginThemeTokenColorRule
} from './plugin-theme-token-colors'
import {
  hasThemeColorValueSyntax,
  isPaintableThemeColorValue
} from '../../theme/theme-color-value-policy'

export type { PluginThemeTokenColorRule }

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

const THEME_TOKEN_SET = new Set<string>(PLUGIN_APP_THEME_TOKENS)

/** Every theme sets these; the rest are optional and derived from them when omitted. */
export const PLUGIN_APP_THEME_REQUIRED_TOKENS = ['--background', '--foreground'] as const

// Why: an omitted token would otherwise keep the built-in value and clash with the theme's
// palette (e.g. a neutral grey selected row on a purple theme). A rule names source tokens
// (first present wins) or mixes the theme's foreground into its background (or `into`); the
// renderer's contrast check still drops any derived pair that ends up unreadable.
export type PluginThemeDerivationRule = readonly string[] | { mixForeground: number; into?: string }

const DERIVED_TOKENS: Record<string, PluginThemeDerivationRule> = {
  '--editor-surface': ['--background'],
  '--card': ['--background'],
  '--card-foreground': ['--foreground'],
  '--popover': ['--card', '--background'],
  '--popover-foreground': ['--card-foreground', '--foreground'],
  '--primary': ['--foreground'],
  '--primary-foreground': ['--background'],
  '--muted': ['--secondary'],
  '--secondary': ['--muted'],
  '--muted-foreground': { mixForeground: 70 },
  '--border': { mixForeground: 16 },
  '--floating-border': ['--border'],
  '--menu-separator': ['--border'],
  '--accent': { mixForeground: 12 },
  '--accent-foreground': ['--foreground'],
  '--secondary-foreground': ['--foreground'],
  '--input': ['--border'],
  '--ring': ['--primary'],
  // Why a lift: Orca draws no line between the left sidebar and the canvas; the surface step is
  // the divider, so a sidebar equal to the background leaves no edge at all.
  '--sidebar': { mixForeground: 8 },
  '--sidebar-foreground': ['--foreground'],
  '--sidebar-primary': ['--primary'],
  '--sidebar-primary-foreground': ['--primary-foreground'],
  '--sidebar-accent': ['--accent'],
  '--sidebar-accent-foreground': ['--accent-foreground'],
  '--sidebar-border': ['--border'],
  '--sidebar-ring': ['--ring'],
  '--worktree-sidebar': ['--sidebar'],
  '--worktree-sidebar-foreground': ['--sidebar-foreground'],
  '--worktree-sidebar-accent': ['--sidebar-accent'],
  '--worktree-sidebar-accent-foreground': ['--sidebar-accent-foreground'],
  '--worktree-sidebar-border': ['--sidebar-border'],
  '--worktree-sidebar-ring': ['--sidebar-ring'],
  '--chart-1': ['--primary']
}

/** Fills omitted tokens from the ones the theme set, in dependency order. */
export function completePluginAppThemeTokens(
  tokens: Record<string, string>
): Record<string, string> {
  const complete = { ...tokens }
  for (const [token, rule] of Object.entries(DERIVED_TOKENS)) {
    if (complete[token]) {
      continue
    }
    const derived =
      'mixForeground' in rule
        ? `color-mix(in srgb, ${complete['--foreground']} ${rule.mixForeground}%, ${complete['--background']})`
        : rule.map((source) => complete[source]).find(Boolean)
    if (derived) {
      complete[token] = derived
    }
  }
  return complete
}

const NON_COLOR_KEYWORDS = new Set([
  'transparent',
  'currentcolor',
  'inherit',
  'initial',
  'unset',
  'revert',
  'revert-layer',
  'none'
])

// Why: values land in CSS custom properties, so only color syntax is accepted: hex, a color
// function, or a bare color name. The renderer also requires CSS.supports('color', value).
function isThemeColorValue(value: string): boolean {
  const normalized = value.trim().toLowerCase()
  return (
    normalized.length <= 64 &&
    !NON_COLOR_KEYWORDS.has(normalized) &&
    (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(normalized) ||
      /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\([0-9.,%/ +-]*(?:deg|turn|rad)?[0-9.,%/ +-]*\)$/.test(
        normalized
      ) ||
      /^[a-z]{3,20}$/.test(normalized))
  )
}

// Why: `transparent` is how a theme removes this border; other tokens must paint a color.
const TRANSPARENT_TOKENS = new Set(['--chat-inline-code-border'])

function isAllowedThemeTokenValue(token: string, value: string): boolean {
  return (
    (TRANSPARENT_TOKENS.has(token) && value.trim().toLowerCase() === 'transparent') ||
    isThemeColorValue(value)
  )
}

const themeBaseSchema = z.enum(['light', 'dark'])

const UNPAINTABLE_COLOR =
  'must be one complete fixed color (system colors, currentColor and light-dark() change with the color scheme)'

function pluginThemeTokensSchema(strictness: PluginArtifactStrictness) {
  const record = z
    .record(
      z.string().refine((token) => THEME_TOKEN_SET.has(token), 'is not a public theme token'),
      z.string()
    )
    .superRefine((tokens, ctx) => {
      for (const [token, value] of Object.entries(tokens)) {
        if (!isAllowedThemeTokenValue(token, value)) {
          ctx.addIssue({ code: 'custom', path: [token], message: 'must be a color value' })
        } else if (strictness === 'strict' && !isPaintableThemeColorValue(value)) {
          // Why strict only: installed themes keep loading and the renderer drops such a token.
          ctx.addIssue({ code: 'custom', path: [token], message: UNPAINTABLE_COLOR })
        }
      }
    })
  return strictness === 'strict'
    ? record
    : z.preprocess(pickKnownArtifactKeys(THEME_TOKEN_SET), record)
}

const hasRequiredTokens = (theme: { tokens: Record<string, string> }): boolean =>
  PLUGIN_APP_THEME_REQUIRED_TOKENS.every((token) => theme.tokens[token])

/** `validate:plugin` refuses unknown keys; shipped clients skip them, so a token or slot added
 *  later never fails a whole theme on an older Orca. */
export type PluginArtifactStrictness = 'strict' | 'tolerant'

/** Keeps only `known` keys of an object; anything else passes through for the schema to reject. */
export function pickKnownArtifactKeys(known: ReadonlySet<string>) {
  return (value: unknown): unknown =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).filter(([key]) => known.has(key)))
      : value
}

function pluginAppThemeArtifactSchema(strictness: PluginArtifactStrictness) {
  const fields = {
    schemaVersion: z.literal(1).optional(),
    base: themeBaseSchema,
    tokens: pluginThemeTokensSchema(strictness),
    tokenColors: (strictness === 'strict'
      ? pluginThemeTokenColorsSchema
      : z.unknown().transform(tolerantPluginThemeTokenColors)
    ).optional(),
    background: (strictness === 'strict'
      ? pluginThemeBackgroundSchema
      : z.unknown().transform(tolerantPluginThemeBackground)
    ).optional(),
    composer: (strictness === 'strict'
      ? pluginThemeComposerSchema
      : z.unknown().transform(tolerantPluginThemeComposer)
    ).optional()
  }
  return (strictness === 'strict' ? z.strictObject(fields) : z.object(fields)).refine(
    hasRequiredTokens,
    `must define ${PLUGIN_APP_THEME_REQUIRED_TOKENS.join(' and ')}`
  )
}

/** Host-owned id; plugin keys keep ids from colliding across publishers. */
export const pluginContentIdSchema = lazyZodSchema(() => z.templateLiteral(['plugin:', z.string()]))

// Why looser values here: the host adds derived color-mix() values; the renderer still accepts
// only paintable colors that CSS parses and checks contrast before painting.
const registrationTokenValueSchema = lazyZodSchema(() =>
  z.string().refine(hasThemeColorValueSyntax, 'must be a color value')
)

const pluginThemeRegistrationSchema = lazyZodSchema(() =>
  z
    .object({
      base: themeBaseSchema,
      tokens: z.record(
        z.string().refine((token) => THEME_TOKEN_SET.has(token)),
        registrationTokenValueSchema
      ),
      tokenColors: pluginThemeTokenColorsSchema.optional(),
      background: tolerantPluginThemeBackgroundRegistration,
      composer: tolerantPluginThemeComposerRegistration,
      id: pluginContentIdSchema,
      /** Changes whenever the theme's content does, so a cached paint can be checked. */
      revision: z.string().max(128),
      pluginKey: z.string(),
      pluginName: z.string(),
      label: z.string()
    })
    .refine(hasRequiredTokens)
)

export type PluginAppThemeArtifact = Pick<
  PluginThemeRegistration,
  'base' | 'tokens' | 'tokenColors'
> & { background?: PluginThemeBackgroundArtifact; composer?: PluginThemeComposer }
export type PluginThemeRegistration = z.infer<typeof pluginThemeRegistrationSchema>

/** Parses a theme and fills its omitted tokens. */
export function parsePluginAppThemeArtifact(
  raw: string,
  strictness: PluginArtifactStrictness = 'tolerant'
): PluginAppThemeArtifact {
  const theme = pluginAppThemeArtifactSchema(strictness).parse(JSON.parse(raw))
  return {
    base: theme.base,
    tokens: completePluginAppThemeTokens(theme.tokens),
    ...(theme.tokenColors?.length ? { tokenColors: theme.tokenColors } : {}),
    ...(theme.background ? { background: theme.background } : {}),
    ...(theme.composer ? { composer: theme.composer } : {})
  }
}

export function isPluginThemeRegistration(value: unknown): value is PluginThemeRegistration {
  return pluginThemeRegistrationSchema.safeParse(value).success
}

import {
  completePluginAppThemeTokens,
  PLUGIN_APP_THEME_REQUIRED_TOKENS,
  PLUGIN_APP_THEME_TOKENS
} from './plugin-theme-artifact'
import { pluginAppThemeCssFallback } from './plugin-theme-css-fallbacks'
import {
  PANEL_DESIGN_TOKEN_ALLOWLIST,
  PANEL_SYNTAX_COLORS,
  panelSyntaxToken,
  type PanelSyntaxColor
} from '../frames/plugin-panel-design-tokens'

const REQUIRED = new Set<string>(PLUGIN_APP_THEME_REQUIRED_TOKENS)

type PluginAppThemeToken = (typeof PLUGIN_APP_THEME_TOKENS)[number]

// Why a full record: a public token added without saying what it paints fails typecheck.
const TOKEN_ROLES: Record<PluginAppThemeToken, string> = {
  '--background': 'App canvas',
  '--editor-surface': 'Code editor and notebook background',
  '--foreground': 'Body text',
  '--card': 'Cards and panels',
  '--card-foreground': 'Text on `--card`',
  '--popover': 'Menus, popovers and dialogs',
  '--popover-foreground': 'Text on `--popover`',
  '--primary': 'Primary buttons',
  '--primary-foreground': 'Text on `--primary`',
  '--secondary': 'Secondary buttons',
  '--secondary-foreground': 'Text on `--secondary`',
  '--muted': 'Quiet fills',
  '--muted-foreground': 'Secondary text',
  '--accent': 'Hover and selected fills',
  '--accent-foreground': 'Text on `--accent`',
  '--border': 'Borders and separators',
  '--floating-border':
    'Outlines of menus, popovers, select lists, hover cards, dialogs, sheets and the command palette',
  '--menu-separator': 'Separator lines inside menus and menu-style command lists',
  '--input': 'Input borders',
  '--ring': 'Focus rings',
  '--chart-1': 'Chart series 1',
  '--chart-2': 'Chart series 2',
  '--chart-3': 'Chart series 3',
  '--chart-4': 'Chart series 4',
  '--chart-5': 'Chart series 5',
  '--sidebar': 'Right sidebar and settings navigation',
  '--sidebar-foreground': 'Text on `--sidebar`',
  '--sidebar-primary': 'Primary controls in sidebars',
  '--sidebar-primary-foreground': 'Text on `--sidebar-primary`',
  '--sidebar-accent': 'Hover and selected rows in sidebars',
  '--sidebar-accent-foreground': 'Text on `--sidebar-accent`',
  '--sidebar-border': 'Sidebar borders',
  '--sidebar-ring': 'Focus rings in sidebars',
  '--worktree-sidebar': 'Left workspace sidebar',
  '--worktree-sidebar-foreground': 'Text on `--worktree-sidebar`',
  '--worktree-sidebar-accent': 'Hover and multi-selected rows in the workspace sidebar',
  '--worktree-sidebar-accent-foreground': 'Text on `--worktree-sidebar-accent`',
  '--worktree-sidebar-border': 'Workspace sidebar borders, including its edge beside the workspace',
  '--worktree-sidebar-section-divider': 'Line between Bots and Projects in the workspace sidebar',
  '--worktree-sidebar-ring': 'Focus rings in the workspace sidebar',
  '--worktree-sidebar-active':
    'The current workspace row; may be translucent, it paints over `--worktree-sidebar`',
  '--worktree-sidebar-active-border': 'Border of the current workspace row',
  '--host-badge': 'Execution-host badge on workspaces (for example `Local`, an SSH host)',
  '--host-badge-foreground': 'Text on `--host-badge`',
  '--tab-bar': 'Strip behind tabs, including the title bar when tabs sit in it',
  '--tab-active': 'Active tab',
  '--tab-active-foreground': 'Active tab text, and inactive tab text on hover',
  '--tab-active-indicator': 'Line marking the active tab and the active right sidebar tool',
  '--tab-inactive': 'Inactive tabs',
  '--tab-inactive-foreground': 'Inactive tab text',
  '--split-divider': 'Divider between split tab groups',
  '--split-divider-hover': 'Split divider while hovered or dragged',
  '--chat-user-message': 'Your messages in chat; may be translucent, it paints over the chat',
  '--chat-bold-foreground': 'Bold text in chat messages',
  '--chat-muted-foreground':
    'Secondary chat text: tool rows, status lines, timestamps and hunk headers',
  '--chat-inline-code': 'Inline code in chat; may be translucent, it paints over the chat',
  '--chat-inline-code-foreground': 'Inline code text in chat',
  '--chat-inline-code-border': 'Border around inline code in chat; `transparent` removes it',
  '--chat-code-block':
    'Code blocks, tool output and diffs in chat; may be translucent, it paints over the chat',
  '--chat-selection': 'Selected text in chat; may be translucent, it paints over the chat',
  '--chat-selection-foreground': 'Text inside a chat selection',
  '--text-link': 'Links in Markdown previews, editors and agent chat',
  '--theme-accent-foreground':
    "Label on a fill of `--text-link` (the accent). Derived from the accent when omitted: near-black or white, whichever reads better. If no label reads on the accent, that fill uses Orca's accent instead; links keep the theme's",
  '--editor-selection':
    'Selected text in the code editor; keep it translucent so find matches show through. An unfocused editor shows it at half its opacity',
  '--diff-added': 'Added-line hue: Monaco overview ruler and chat diff text',
  '--diff-added-background': 'Added lines in diffs',
  '--diff-added-emphasis': 'Added characters within a changed line',
  '--diff-added-gutter': 'Gutter beside added lines',
  '--diff-removed': 'Removed-line hue: Monaco overview ruler and chat diff text',
  '--diff-removed-background': 'Removed lines in diffs',
  '--diff-removed-emphasis': 'Removed characters within a changed line',
  '--diff-removed-gutter': 'Gutter beside removed lines',
  '--git-decoration-added': 'Added files in the file explorer and source control',
  '--git-decoration-modified': 'Modified files',
  '--git-decoration-deleted': 'Deleted files',
  '--git-decoration-renamed': 'Renamed files',
  '--git-decoration-untracked': 'Untracked files',
  '--git-decoration-copied': 'Copied files',
  '--git-decoration-ignored': 'Git-ignored files'
}

// Why: these mix per mode in main.css, come from chat-internal colors that authors cannot set,
// or fall back differently per surface.
const OMITTED_DESCRIPTIONS: Partial<Record<PluginAppThemeToken, string>> = {
  '--tab-active':
    'light: same as `--tab-bar`; dark: `--foreground` mixed into `--tab-bar`, up to 11%, as deep as keeps the active tab text and line as readable as at 6% (never under 6%)',
  '--tab-inactive':
    'light: `--foreground` mixed into `--tab-bar`, up to 8%, as deep as keeps tab text as readable as at 4% (never under 4%); dark: same as `--tab-bar`',
  '--tab-active-indicator':
    'tab line: same as `--tab-active-foreground`; right sidebar tool line: same as `--foreground`',
  '--worktree-sidebar-active-border': 'a mix of `--worktree-sidebar-border`',
  '--chat-user-message': '`--foreground` mixed lightly into the chat background',
  '--chat-bold-foreground': 'the chat text color around it',
  '--chat-muted-foreground': '`--muted-foreground` as chat paints it',
  '--chat-inline-code': '`--foreground` mixed lightly into the chat background',
  '--chat-inline-code-foreground': '`--foreground` mixed 85% into the chat background',
  '--chat-inline-code-border': '`--foreground` at 9% light and 8% dark over the chat',
  '--chat-code-block': '`--foreground` mixed lightly into the chat background',
  '--chat-selection':
    "`--text-link` (else Orca's link blue) mixed into the chat background, up to 30% light and 40% dark, as deep as keeps selected text 4.5:1 (never under 15%)",
  '--chat-selection-foreground': 'same as `--foreground`'
}

/** What an omitted token becomes, read back from the real derivation with every other token
 *  standing in as `var(<name>)`, so the table cannot drift from what Orca applies. */
function omittedValueFor(token: PluginAppThemeToken, base: 'light' | 'dark'): string {
  const described = OMITTED_DESCRIPTIONS[token]
  if (described) {
    return described
  }
  const others = Object.fromEntries(
    PLUGIN_APP_THEME_TOKENS.filter((other) => other !== token).map((other) => [
      other,
      `var(${other})`
    ])
  )
  const cssFallback = pluginAppThemeCssFallback(token, base)
  if (cssFallback && 'tint' in cssFallback) {
    return `\`${cssFallback.tint}\` at ${cssFallback.percent}% opacity`
  }
  const derived = cssFallback
    ? 'mixForeground' in cssFallback
      ? `color-mix(in srgb, var(--foreground) ${cssFallback.mixForeground}%, var(${cssFallback.into ?? '--background'}))`
      : `var(${cssFallback[0]})`
    : completePluginAppThemeTokens(others)[token]
  if (derived === undefined) {
    return "Orca's built-in color"
  }
  const mix = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, var\((--[\w-]+)\)\)$/.exec(derived)
  if (mix) {
    return `\`${mix[1]}\` mixed ${mix[2]}% into \`${mix[3]}\``
  }
  return derived.replace(/^var\((--[\w-]+)\)$/, 'same as `$1`')
}

function omittedValue(token: PluginAppThemeToken): string {
  const light = omittedValueFor(token, 'light')
  const dark = omittedValueFor(token, 'dark')
  return light === dark ? light : `light: ${light}; dark: ${dark}`
}

const APP_THEME_TOKENS: ReadonlySet<string> = new Set(PLUGIN_APP_THEME_TOKENS)
const isAppThemeToken = (token: string): token is PluginAppThemeToken => APP_THEME_TOKENS.has(token)
// Frame variables that are not colours of an app theme.
const FRAME_ONLY_ROLES: Record<string, string> = {
  '--radius': 'Corner radius of cards and controls',
  '--font-sans':
    'Interface font stack. Fonts Orca loads itself (the default Geist, plugin fonts) are not in frames, so the next installed font in the stack is used',
  '--font-mono': 'Monospace font stack for code'
}

// Why a full record: a syntax color added without saying what it paints fails typecheck.
const SYNTAX_ROLES: Record<PanelSyntaxColor, string> = {
  comment: 'Comments (`comment`)',
  keyword: 'Keywords (`keyword`)',
  string: 'Strings (`string`)',
  number: 'Numbers (`constant.numeric`)',
  function: 'Function names (`entity.name.function`)',
  type: 'Type names (`entity.name.type`)',
  variable: 'Variables (`variable`)',
  constant: 'Constants (`constant`)',
  operator: 'Operators (`keyword.operator`)',
  tag: 'Markup tags (`entity.name.tag`)',
  attribute: 'Markup attributes (`entity.other.attribute-name`)'
}

const SYNTAX_SOURCE = 'code editor theme'

/** The `--orca-*` CSS variables panel and editor frames get, with what each paints. */
export function pluginFrameThemeVariables(): { variable: string; token: string; paints: string }[] {
  return [
    ...PANEL_DESIGN_TOKEN_ALLOWLIST.map((token) => ({
      variable: `--orca-${token.slice(2)}`,
      token,
      paints: isAppThemeToken(token) ? TOKEN_ROLES[token] : (FRAME_ONLY_ROLES[token] ?? '')
    })),
    ...PANEL_SYNTAX_COLORS.map((name) => ({
      variable: `--orca-${panelSyntaxToken(name).slice(2)}`,
      token: SYNTAX_SOURCE,
      paints: `${SYNTAX_ROLES[name]} in the code editor's theme`
    }))
  ]
}

/** Colour token list for theme authors, rendered from the public token set. */
export function renderPluginThemeTokenReference(): string {
  const lines = [
    '# Orca app theme tokens',
    '',
    '<!-- Generated by `pnpm generate:plugin-schemas` from src/shared/plugins. Do not edit. -->',
    '',
    'Every key an app theme may set in `tokens` (see [plugin themes](plugin-themes.md)). Any other key is refused. An omitted token falls back as listed; when that source is omitted too, it falls back the same way in turn.',
    '',
    '| Token | Paints | Required | When omitted |',
    '| --- | --- | --- | --- |',
    ...PLUGIN_APP_THEME_TOKENS.map(
      (token) =>
        `| \`${token}\` | ${TOKEN_ROLES[token]} | ${REQUIRED.has(token) ? 'yes' : 'no'} | ${REQUIRED.has(token) ? '' : omittedValue(token)} |`
    ),
    '',
    '## Frame CSS variables',
    '',
    "Panel and custom editor frames get these stable variables, set from Orca's active theme and fonts and updated in place when they change. Other tokens are not exposed to frames.",
    '',
    '| Variable | Orca token |',
    '| --- | --- |',
    ...pluginFrameThemeVariables().map(({ variable, token, paints }) =>
      token === SYNTAX_SOURCE
        ? `| \`${variable}\` | ${paints} |`
        : `| \`${variable}\` | \`${token}\` |`
    ),
    '',
    "The `--orca-syntax-*` colors are what Orca's code editor paints with: the editor theme chosen in Settings → Appearance, which can differ from the app theme and its light or dark mode. A theme's `tokenColors` reach them through the TextMate scope in parentheses; a scope the theme leaves unset is the editor's built-in color, or its text color where the editor has none."
  ]
  return `${lines.join('\n')}\n`
}

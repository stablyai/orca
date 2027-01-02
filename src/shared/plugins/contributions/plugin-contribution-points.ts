import {
  PLUGIN_USAGE_PROVIDER_LIMIT,
  PLUGIN_USAGE_PROVIDERS_SINCE,
  pluginUsageProviderContributionSchema
} from './plugin-usage-provider-contribution'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { PluginCatalogType } from '../catalog/plugin-catalog-types'
import {
  PLUGIN_CHAT_APP_LIMIT,
  PLUGIN_CHAT_APPS_ENABLED,
  pluginChatAppContributionSchema
} from './plugin-chat-app-contribution'
import {
  PLUGIN_COMMAND_LIMIT,
  pluginCommandContributionSchema
} from './plugin-command-contribution'
import {
  PLUGIN_ICON_THEME_LIMIT,
  PLUGIN_KEYBINDING_LIMIT,
  PLUGIN_LANGUAGE_PACK_LIMIT,
  PLUGIN_SYNTAX_LIMIT,
  PLUGIN_TERMINAL_THEME_LIMIT,
  PLUGIN_THEME_LIMIT,
  PLUGIN_VM_RECIPE_LIMIT,
  pluginKeybindingContributionSchema,
  pluginLanguagePackContributionSchema,
  pluginSyntaxContributionSchema,
  pluginThemeContributionSchema,
  pluginVmRecipeContributionSchema
} from './plugin-content-pack-contributions'
import {
  PLUGIN_EVENT_SUBSCRIPTION_LIMIT,
  pluginEventContributionSchema
} from './plugin-event-contribution'
import { PLUGIN_HOOK_LIMIT, pluginHookContributionSchema } from './plugin-hook-contribution'
import {
  PLUGIN_FONT_LIMIT,
  PLUGIN_FONTS_SINCE,
  pluginFontContributionSchema
} from './plugin-font-contribution'
import type { PluginExecutionProfile } from './plugin-execution-profile'
import {
  PLUGIN_CUSTOM_EDITOR_LIMIT,
  pluginCustomEditorContributionSchema
} from './plugin-custom-editor-contribution'
import {
  PLUGIN_NEW_FILE_LIMIT,
  pluginNewFileContributionSchema
} from './plugin-new-file-contribution'
import { PLUGIN_PANEL_LIMIT, pluginPanelContributionSchema } from './plugin-panel-contribution'
import {
  pluginFieldDoc,
  PLUGIN_CHAT_APPS_SINCE,
  PLUGIN_HOOKS_SINCE,
  PLUGIN_MANIFEST_V2_SINCE,
  PLUGIN_PANEL_BRIDGE_SINCE,
  PLUGIN_SCHEMA_SINCE_V1
} from '../manifest/plugin-schema-field-docs'
import {
  PLUGIN_MCP_SERVER_LIMIT,
  PLUGIN_MCP_SERVERS_SINCE,
  pluginMcpServerContributionSchema
} from './plugin-mcp-server-contribution'
import {
  PLUGIN_STATUS_BAR_ITEM_LIMIT,
  PLUGIN_STATUS_BAR_SINCE,
  pluginStatusBarItemContributionSchema
} from './plugin-status-bar-item-contribution'
import {
  PLUGIN_SETTING_LIMIT,
  pluginSettingContributionSchema
} from './plugin-settings-contribution'

/** Every `contributes` key, in manifest order. Adding a point starts here. */
export const PLUGIN_CONTRIBUTION_POINTS = [
  'panels',
  'commands',
  'events',
  'hooks',
  'languagePacks',
  'keybindings',
  'vmRecipes',
  'themes',
  'terminalThemes',
  'iconThemes',
  'fonts',
  'syntaxes',
  'customEditors',
  'newFiles',
  'settings',
  'statusBarItems',
  'usageProviders',
  'mcpServers',
  'chatApps'
] as const

export type PluginContributionPoint = (typeof PLUGIN_CONTRIBUTION_POINTS)[number]

/** The points this Orca reads: all but those behind a switch that is off. */
export const PLUGIN_READABLE_CONTRIBUTION_POINTS = PLUGIN_CONTRIBUTION_POINTS.filter(
  (point) => point !== 'chatApps' || PLUGIN_CHAT_APPS_ENABLED
)

/** `contributes` keys held for planned points, so each can ship later as an additive minor
 *  instead of a new manifest format. Each must stay empty until its format is defined.
 *  `skills` keeps the meaning agent-plugin formats such as Claude Code's give it; `agents` is left
 *  unclaimed because those formats use it for subagent files. */
export const PLUGIN_RESERVED_CONTRIBUTION_POINTS = {
  agentHarnesses: 'coding-agent harness definitions',
  skills: 'agent skills',
  taskSources: 'task sources',
  connections: 'account connections',
  sidebarCards: 'sidebar cards'
} as const

type PluginReservedContributionPoint = keyof typeof PLUGIN_RESERVED_CONTRIBUTION_POINTS

/** The intended shape of each reserved point. */
export const PLUGIN_PLANNED_CONTRIBUTION_POINTS: Readonly<
  Record<PluginReservedContributionPoint, string>
> = {
  taskSources:
    'Issue and task providers such as Asana, Linear or Jira, declared as data that a worker fills with tasks.',
  connections:
    'Account providers with a host-run sign-in, so a plugin never handles credentials itself.',
  agentHarnesses:
    'New coding-agent harnesses described as data: how to launch them and read their status.',
  sidebarCards: 'Declarative left-sidebar cards with fixed layouts whose values a worker updates.',
  skills: 'Agent skills shipped as files that Orca installs for the agents it launches.'
}

function reservedList(purpose: string) {
  // Why a refine, not max(0): the issue then carries the reason; maxItems still reaches editors.
  return z
    .array(z.unknown())
    .refine((list) => list.length === 0, `is reserved for ${purpose} and must be empty for now`)
    .optional()
    .meta({
      ...pluginFieldDoc(
        `Reserved for ${purpose}; must be empty until their format is defined.`,
        PLUGIN_MANIFEST_V2_SINCE
      ),
      maxItems: 0
    })
}

function contributionList<Item extends z.ZodType>(
  item: Item,
  limit: number,
  description: string,
  since: string
) {
  return z
    .array(item)
    .max(limit)
    .default([])
    .meta(pluginFieldDoc(`${description} At most ${limit}.`, since))
}

const V1 = PLUGIN_SCHEMA_SINCE_V1
const NEXT = PLUGIN_MANIFEST_V2_SINCE

export const pluginContributesFields = {
  panels: contributionList(
    pluginPanelContributionSchema,
    PLUGIN_PANEL_LIMIT,
    'Sidebar panels and full pages.',
    V1
  ),
  commands: contributionList(
    pluginCommandContributionSchema,
    PLUGIN_COMMAND_LIMIT,
    'Command palette entries.',
    V1
  ),
  events: contributionList(
    pluginEventContributionSchema,
    PLUGIN_EVENT_SUBSCRIPTION_LIMIT,
    'Events delivered to the plugin worker.',
    V1
  ),
  hooks: contributionList(
    pluginHookContributionSchema,
    PLUGIN_HOOK_LIMIT,
    'Hooks the worker runs before or after Orca acts; Orca waits only on plugins that list one.',
    PLUGIN_HOOKS_SINCE
  ),
  languagePacks: contributionList(
    pluginLanguagePackContributionSchema,
    PLUGIN_LANGUAGE_PACK_LIMIT,
    'Interface translations.',
    V1
  ),
  keybindings: contributionList(
    pluginKeybindingContributionSchema,
    PLUGIN_KEYBINDING_LIMIT,
    'Keyboard shortcuts for contributed commands.',
    V1
  ),
  vmRecipes: contributionList(
    pluginVmRecipeContributionSchema,
    PLUGIN_VM_RECIPE_LIMIT,
    'Virtual machine environment recipes.',
    V1
  ),
  themes: contributionList(
    pluginThemeContributionSchema,
    PLUGIN_THEME_LIMIT,
    'App color themes.',
    NEXT
  ),
  terminalThemes: contributionList(
    pluginThemeContributionSchema,
    PLUGIN_TERMINAL_THEME_LIMIT,
    'Terminal ANSI palettes.',
    NEXT
  ),
  iconThemes: contributionList(
    pluginThemeContributionSchema,
    PLUGIN_ICON_THEME_LIMIT,
    'File icon themes.',
    NEXT
  ),
  fonts: contributionList(
    pluginFontContributionSchema,
    PLUGIN_FONT_LIMIT,
    'Font families for the terminal, editor and interface font pickers.',
    PLUGIN_FONTS_SINCE
  ),
  syntaxes: contributionList(
    pluginSyntaxContributionSchema,
    PLUGIN_SYNTAX_LIMIT,
    'Syntax highlighting for editor languages.',
    NEXT
  ),
  customEditors: contributionList(
    pluginCustomEditorContributionSchema,
    PLUGIN_CUSTOM_EDITOR_LIMIT,
    'Editors that open files of given types in the editor tab.',
    NEXT
  ),
  newFiles: contributionList(
    pluginNewFileContributionSchema,
    PLUGIN_NEW_FILE_LIMIT,
    'Untitled files the user can create from the + menu and the command palette.',
    NEXT
  ),
  settings: contributionList(
    pluginSettingContributionSchema,
    PLUGIN_SETTING_LIMIT,
    'Settings Orca shows under the plugin in Settings; code reads them with `settings.get` (`settings:own`).',
    PLUGIN_PANEL_BRIDGE_SINCE
  ),
  statusBarItems: contributionList(
    pluginStatusBarItemContributionSchema,
    PLUGIN_STATUS_BAR_ITEM_LIMIT,
    'Items in the status bar; pressing one runs its `command`, and a worker changes them with `statusBar.update`. With `main`, the worker runs for as long as the plugin is enabled.',
    PLUGIN_STATUS_BAR_SINCE
  ),
  usageProviders: lazyZodSchema(() =>
    z
      .array(pluginUsageProviderContributionSchema)
      .min(1)
      .max(PLUGIN_USAGE_PROVIDER_LIMIT)
      .optional()
      .meta(
        pluginFieldDoc(
          'Local desktop usage rows published by the worker.',
          PLUGIN_USAGE_PROVIDERS_SINCE
        )
      )
  ),
  mcpServers: contributionList(
    pluginMcpServerContributionSchema,
    PLUGIN_MCP_SERVER_LIMIT,
    'MCP servers Orca offers to the agents it launches on this host, listed under From plugins in Settings → MCP servers.',
    PLUGIN_MCP_SERVERS_SINCE
  )
} satisfies Record<Exclude<PluginContributionPoint, 'chatApps'>, z.ZodType>

const chatAppsField = () => ({
  // Why no empty list: an older Orca refuses the key even then, and the floor skips empty lists.
  chatApps: z
    .array(pluginChatAppContributionSchema)
    .min(1)
    .max(PLUGIN_CHAT_APP_LIMIT)
    .optional()
    .meta(
      pluginFieldDoc(
        `Chat apps the worker connects, listed under Connectors. At most ${PLUGIN_CHAT_APP_LIMIT}.`,
        PLUGIN_CHAT_APPS_SINCE
      )
    )
})

/** Points behind a switch, in the shape only while it is on. */
export const pluginSwitchedContributesFields = PLUGIN_CHAT_APPS_ENABLED
  ? chatAppsField()
  : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: its one field is optional, so parsed values fit the type with or without it.
    ({} as ReturnType<typeof chatAppsField>)

export const pluginReservedContributesFields = {
  agentHarnesses: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.agentHarnesses),
  skills: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.skills),
  taskSources: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.taskSources),
  connections: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.connections),
  sidebarCards: reservedList(PLUGIN_RESERVED_CONTRIBUTION_POINTS.sidebarCards)
} satisfies Record<PluginReservedContributionPoint, z.ZodType>

type ContributionPointPolicy = {
  /** Least execution profile allowed to carry a non-empty list of this point. */
  execution: PluginExecutionProfile
  /** Catalog type a release declares for this point; null when `main` already implies it. */
  catalogType: PluginCatalogType | null
  /** Its bytes act later under user or agent authority, so approval names the exact content.
   *  Executable points (panels, events) are bound by their execution profile instead. A dev folder
   *  binds only its manifest and the files hashDeclarativePluginContent lists, so add any it reads. */
  bindsContent: boolean
}

export const PLUGIN_CONTRIBUTION_POINT_POLICY: Record<
  PluginContributionPoint,
  ContributionPointPolicy
> = {
  panels: { execution: 'sandboxed-ui', catalogType: 'panel', bindsContent: false },
  // Why unbound: an alias command only names a built-in action; it carries no bytes.
  commands: { execution: 'declarative', catalogType: 'instructions', bindsContent: false },
  // Why no catalog type: events need a worker, which `main` already declares.
  events: { execution: 'trusted-worker', catalogType: null, bindsContent: false },
  // Why trusted-worker: a hook changes or refuses what Orca does, which only full access may.
  hooks: { execution: 'trusted-worker', catalogType: null, bindsContent: false },
  languagePacks: { execution: 'data', catalogType: 'interface-language', bindsContent: false },
  keybindings: { execution: 'declarative', catalogType: 'instructions', bindsContent: true },
  vmRecipes: { execution: 'declarative', catalogType: 'instructions', bindsContent: true },
  themes: { execution: 'data', catalogType: 'app-theme', bindsContent: false },
  terminalThemes: { execution: 'data', catalogType: 'terminal-theme', bindsContent: false },
  iconThemes: { execution: 'data', catalogType: 'icon-theme', bindsContent: false },
  // Why no catalog type: older catalogs would drop a release naming one, and a font is inert data.
  fonts: { execution: 'data', catalogType: null, bindsContent: false },
  syntaxes: { execution: 'data', catalogType: 'syntax', bindsContent: false },
  customEditors: { execution: 'sandboxed-ui', catalogType: 'editor', bindsContent: false },
  // Why data and no catalog type: a template is inert text that seeds a file the user asked for;
  // whatever opens that file (a syntax, an editor) carries its own type.
  newFiles: { execution: 'data', catalogType: null, bindsContent: false },
  // Why sandboxed-ui: only code reads a setting, and panels are the least code there is.
  settings: { execution: 'sandboxed-ui', catalogType: null, bindsContent: false },
  // Why declarative: a static item only names its own command; updating it needs a worker.
  usageProviders: { execution: 'trusted-worker', catalogType: null, bindsContent: false },
  statusBarItems: { execution: 'declarative', catalogType: null, bindsContent: false },
  // Why bound: a command server runs on the host for every agent session, so approval names it.
  mcpServers: { execution: 'declarative', catalogType: 'instructions', bindsContent: true },
  // Why no catalog type: a chat app needs a worker, which `main` already declares.
  chatApps: { execution: 'trusted-worker', catalogType: null, bindsContent: false }
}

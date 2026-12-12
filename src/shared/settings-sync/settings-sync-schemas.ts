import { z } from 'zod'
import { isPluginUiLanguage, normalizeUiLanguage } from '../i18n/ui-language'
import { TERMINAL_THEME_CATALOG } from '../terminal-themes/terminal-theme-catalog'
import { TERMINAL_COLOR_KEYS } from '../terminal-themes/terminal-custom-themes'
import { APP_ICON_OPTIONS } from '../app-lifecycle/identity/app-icon'
import { TASK_PROVIDERS } from '../work-items/task-providers'
import { GIT_DIFF_ENCODINGS } from '../git/diff/git-diff-encoding'
import { TUI_AGENT_AUTO_PICK_ORDER } from '../agent-launch/catalog/tui-agent-selection'
import { AI_TEXT_ACTION_IDS } from '../source-control/ai/recipes/source-control-ai-actions'
import {
  MAX_DICTATION_TERM_LENGTH,
  MAX_DICTATION_TERMS
} from '../speech/dictation/dictation-dictionary'
import { isStructuredAgentId } from '../agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { SettingsSyncCategory } from './settings-sync-types'
import {
  buildPlatformSettingRules,
  buildPortableGlobalSettingRules
} from './settings-sync-global-rules'
import {
  buildPortableUiSettingRules,
  PORTABLE_UI_SETTING_KEYS,
  STATUS_BAR_USAGE_PROVIDER_IDS
} from './settings-sync-ui-rules'

export { PORTABLE_UI_SETTING_KEYS }

export const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
export const APP_ICON_IDS = new Set<string>(APP_ICON_OPTIONS.map((o) => o.id))
export const TASK_PROVIDER_IDS = new Set<string>(TASK_PROVIDERS)
export const GIT_DIFF_ENCODING_IDS = new Set<string>(GIT_DIFF_ENCODINGS)
export const TUI_AGENT_IDS = new Set<string>(TUI_AGENT_AUTO_PICK_ORDER)
export const BUILTIN_TERMINAL_THEME_IDS = new Set<string>(Object.keys(TERMINAL_THEME_CATALOG))
export const TERMINAL_COLOR_KEY_SET = new Set<string>(TERMINAL_COLOR_KEYS)
export const AI_TEXT_OPERATION_SET = new Set<string>(AI_TEXT_ACTION_IDS)

export const MAX_KEYBINDINGS_PER_BUCKET = 256
export const MAX_CUSTOM_THEMES = 200
export const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

export const BUILTIN_NOTIFICATION_SOUNDS = [
  'beep',
  'blip',
  'blop',
  'bong',
  'clack',
  'ding',
  'none',
  'sonar',
  'system',
  'thump',
  'two-tone'
] as const

export const BUILTIN_NOTIFICATION_SOUND_SET = new Set<string>(BUILTIN_NOTIFICATION_SOUNDS)

export const PORTABLE_NOTIFICATION_KEYS = [
  'enabled',
  'agentTaskComplete',
  'agentNeedsInput',
  'terminalBell',
  'suppressWhenFocused',
  'customSoundId',
  'customSoundVolume'
] as const

// `voice.enabled`, `voice.unloadModelAfterMinutes`, and `voice.aiCleanup` (consent-gated) stay local.
export const PORTABLE_VOICE_KEYS = [
  'dictationLanguage',
  'dictationMode',
  'dictationHoldToRecord',
  'removeFillerWords',
  'terminalConfirmBeforeInsert',
  'stopAfterSilenceSeconds',
  'dictationTerms',
  'dictationRepoNameHint',
  'aiCleanupInstructions',
  'dictationCorrectionWord'
] as const

export const PORTABLE_NATIVE_CHAT_APPEARANCE_KEYS = [
  'fontSize',
  'codeFontSize',
  'lineHeight',
  'width',
  'contrast',
  'matchTerminalInterface'
] as const

export const CLEARABLE_GLOBAL_SETTING_KEYS = new Set<string>([
  'leftSidebarTintColor',
  'leftSidebarTintOpacity',
  'terminalMinimumContrastRatio',
  'terminalPaddingX',
  'terminalPaddingY',
  'terminalCursorOpacity',
  'terminalColorOverrides',
  'terminalColorOverridesLight',
  'terminalWordSeparator',
  'editorFontSize',
  'editorFontWeight',
  'editorLineHeight',
  'editorLigatures',
  'nativeChatAppearance',
  'nativeChatProviders',
  'newTabMenuLayout',
  'floatingTerminalNewTabMenuLayout',
  'projectGroupingMode'
])

export const CLEARABLE_UI_SETTING_KEYS = new Set<string>([
  'statusBarUsageFormat',
  'activityBarOrder',
  'activityBarHidden'
])

export const CLEARABLE_PLATFORM_SETTING_KEYS = new Set<string>(['primarySelectionMiddleClickPaste'])

export type SettingRule = {
  readonly category: SettingsSyncCategory
  readonly schema: z.ZodTypeAny
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function readOwnField(target: object, key: string): unknown {
  if (!Object.hasOwn(target, key)) {
    return undefined
  }
  return Reflect.get(target, key)
}

function buildAllowlistSchemas() {
  const finiteNumber = (min: number, max: number) => z.number().finite().min(min).max(max)
  const boundedString = (max: number) => z.string().max(max)
  const hexColorString = z.string().regex(/^#[0-9a-fA-F]{3,8}$/)

  const colorOverridesSchema = z
    .record(z.string().min(1).max(40), hexColorString)
    .refine((rec) => Object.keys(rec).every((k) => TERMINAL_COLOR_KEY_SET.has(k)))

  // Composite schemas intentionally omit `.strict()` so v(N+1) sub-keys never break vN clients.
  const notificationsPortableSchema = z.object({
    enabled: z.boolean().optional(),
    agentTaskComplete: z.boolean().optional(),
    agentNeedsInput: z.boolean().optional(),
    terminalBell: z.boolean().optional(),
    suppressWhenFocused: z.boolean().optional(),
    customSoundId: z.enum(BUILTIN_NOTIFICATION_SOUNDS).optional(),
    customSoundVolume: finiteNumber(0, 100).optional()
  })

  const dictationTermSchema = z.object({
    term: z.string().min(1).max(MAX_DICTATION_TERM_LENGTH),
    heardAs: z.string().min(1).max(MAX_DICTATION_TERM_LENGTH).optional(),
    hint: z.literal(true).optional()
  })

  const voicePortableSchema = z.object({
    dictationLanguage: boundedString(32).optional(),
    dictationMode: z.enum(['toggle', 'hold']).optional(),
    dictationHoldToRecord: z.boolean().optional(),
    removeFillerWords: z.boolean().optional(),
    terminalConfirmBeforeInsert: z.boolean().optional(),
    stopAfterSilenceSeconds: finiteNumber(0, 600).nullable().optional(),
    dictationTerms: z.array(dictationTermSchema).max(MAX_DICTATION_TERMS).optional(),
    dictationRepoNameHint: z.boolean().optional(),
    aiCleanupInstructions: boundedString(2_000).optional(),
    dictationCorrectionWord: boundedString(64).optional()
  })

  const sourceControlAiPortableSchema = z.object({
    enabled: z.boolean().optional(),
    instructionsByOperation: z
      .record(z.string().min(1).max(64), boundedString(2_000))
      .refine((rec) => Object.keys(rec).every((k) => AI_TEXT_OPERATION_SET.has(k)))
      .optional(),
    prCreationDefaults: z
      .object({
        draft: z.boolean().optional(),
        useTemplate: z.boolean().optional(),
        generateDetailsOnOpen: z.boolean().optional(),
        openAfterCreate: z.boolean().optional()
      })
      .optional()
  })

  const commitMessageAiPortableSchema = z.object({
    customPrompt: boundedString(2_000).optional()
  })

  const nativeChatAppearancePortableSchema = z.object({
    fontSize: finiteNumber(12, 28).optional(),
    codeFontSize: finiteNumber(10, 24).optional(),
    lineHeight: finiteNumber(1.2, 2.2).optional(),
    width: z.enum(['comfortable', 'wide', 'full']).optional(),
    contrast: finiteNumber(50, 150).optional(),
    matchTerminalInterface: z.boolean().optional()
  })

  const nativeChatProvidersPortableSchema = z
    .record(z.string().min(1).max(64), z.boolean())
    .refine((rec) => Object.keys(rec).every((k) => isStructuredAgentId(k)))

  const newTabMenuLayoutSchema = z.object({
    order: z.array(z.string().min(1).max(120)).max(128),
    hidden: z.array(z.string().min(1).max(120)).max(128)
  })

  const statusBarUsageFormatSchema = z.object({
    template: boundedString(200),
    byProvider: z
      .record(z.string().min(1).max(40), boundedString(200))
      .refine((rec) => Object.keys(rec).every((k) => STATUS_BAR_USAGE_PROVIDER_IDS.has(k)))
      .optional()
  })

  const globalRules = buildPortableGlobalSettingRules({
    finiteNumber,
    boundedString,
    hexColorString,
    colorOverridesSchema,
    notificationsPortableSchema,
    voicePortableSchema,
    sourceControlAiPortableSchema,
    commitMessageAiPortableSchema,
    nativeChatAppearancePortableSchema,
    nativeChatProvidersPortableSchema,
    newTabMenuLayoutSchema,
    isAllowedUiLanguage: (v) => !isPluginUiLanguage(v) && normalizeUiLanguage(v) === v,
    appIconIds: APP_ICON_IDS,
    taskProviderIds: TASK_PROVIDER_IDS,
    gitDiffEncodingIds: GIT_DIFF_ENCODING_IDS,
    tuiAgentIds: TUI_AGENT_IDS,
    maxCustomThemes: MAX_CUSTOM_THEMES
  })

  const platformRules = buildPlatformSettingRules(finiteNumber)
  const uiRules = buildPortableUiSettingRules({
    finiteNumber,
    boundedString,
    statusBarUsageFormatSchema
  })

  return {
    notificationsPortableSchema,
    voicePortableSchema,
    sourceControlAiPortableSchema,
    commitMessageAiPortableSchema,
    nativeChatAppearancePortableSchema,
    nativeChatProvidersPortableSchema,
    statusBarUsageFormatSchema,
    globalRules,
    platformRules,
    uiRules
  }
}

export type AllowlistSchemas = ReturnType<typeof buildAllowlistSchemas>
let cachedAllowlistSchemas: AllowlistSchemas | null = null

export function getAllowlistSchemas(): AllowlistSchemas {
  if (!cachedAllowlistSchemas) {
    cachedAllowlistSchemas = buildAllowlistSchemas()
  }
  return cachedAllowlistSchemas
}

export function isSyncKeyIgnored(
  ignoredKeys: ReadonlySet<string> | undefined,
  scope: 'settings' | 'ui' | 'platformSettings' | 'keybindings',
  key: string,
  options: { platform?: string; parentKey?: string } = {}
): boolean {
  if (!ignoredKeys || ignoredKeys.size === 0) {
    return false
  }
  if (scope === 'keybindings') {
    return ignoredKeys.has('keybindings') || ignoredKeys.has(key)
  }
  if (scope === 'ui') {
    if (options.parentKey && ignoredKeys.has(`ui.${options.parentKey}`)) {
      return true
    }
    return ignoredKeys.has(`ui.${key}`)
  }
  if (scope === 'platformSettings') {
    if (options.platform && ignoredKeys.has(`platformSettings.${options.platform}.${key}`)) {
      return true
    }
    // Check legacy `settings.<key>` for backwards compatibility with previously persisted ignore lists.
    return ignoredKeys.has(`platformSettings.${key}`) || ignoredKeys.has(`settings.${key}`)
  }
  if (options.parentKey) {
    const topParent = options.parentKey.split('.')[0]!
    if (
      ignoredKeys.has(`settings.${topParent}`) ||
      ignoredKeys.has(`settings.${options.parentKey}`)
    ) {
      return true
    }
    return ignoredKeys.has(`settings.${options.parentKey}.${key}`)
  }
  return ignoredKeys.has(`settings.${key}`)
}
export { isKeybindingActionIgnored, stripIgnoredKeybindings } from './settings-sync-forbidden'
